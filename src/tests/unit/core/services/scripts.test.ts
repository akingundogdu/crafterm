import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadScript } from '@core/services/scripts/scripts.service'

// Templates ship under src/resources/runtime/templates; in tests cwd is the repo root.
const TEMPLATES = join(process.cwd(), 'src', 'resources', 'runtime', 'templates')

// Replica of the main process's shq() (index.ts) so golden tests reproduce the
// exact pre-refactor command strings.
const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

describe('loadScript', () => {
  it('substitutes every token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpl-'))
    writeFileSync(join(dir, 't.tmpl'), 'a {{x}} b {{y}} {{x}}')
    expect(loadScript(dir, 't.tmpl', { x: '1', y: '2' })).toBe('a 1 b 2 1')
    rmSync(dir, { recursive: true, force: true })
  })

  it('throws on a missing template', () => {
    expect(() => loadScript(TEMPLATES, 'does-not-exist.tmpl', {})).toThrow()
  })

  it('throws when a placeholder is left unreplaced', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpl-'))
    writeFileSync(join(dir, 't.tmpl'), 'a {{x}} {{missing}}')
    expect(() => loadScript(dir, 't.tmpl', { x: '1' })).toThrow(/missing/)
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('self-update.sh.tmpl', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'self update-'))
    for (const path of ['bin', 'dist/mac/Crafterm.app', 'Applications/Crafterm.app']) {
      mkdirSync(join(dir, path), { recursive: true })
    }
    writeFileSync(join(dir, 'dist/mac/Crafterm.app/version'), 'new')
    writeFileSync(join(dir, 'Applications/Crafterm.app/version'), 'old')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  // Runs the rendered script with stand-ins for every command that reaches the system. pgrep finds
  // the app `checks` times and then answers `last`.
  const update = (shell: string, { checks = 0, last = 1, registered = 0 } = {}) => {
    const stub = (name: string, body: string): void =>
      writeFileSync(join(dir, 'bin', name), `#!/bin/sh\necho "${name} $*" >> "$CALLS"\n${body}\n`, { mode: 0o755 })
    stub('pgrep', `[ "$(grep -c '^pgrep' "$CALLS")" -le ${checks} ] && exit 0; exit ${last}`)
    stub('sleep', 'exit 0')
    stub('open', 'exit 0')
    stub('lsregister', `exit ${registered}`)
    const calls = join(dir, 'calls')
    const steps = loadScript(TEMPLATES, 'self-update.sh.tmpl', {
      appName: shq('Crafterm'),
      distDir: shq(join(dir, 'dist')),
      appBundle: shq('Crafterm.app'),
      dest: shq(join(dir, 'Applications/Crafterm.app')),
      lsregister: shq(join(dir, 'bin/lsregister'))
    })
    const { status, stdout } = spawnSync(shell, ['-c', steps], {
      encoding: 'utf8',
      env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, CALLS: calls }
    })
    return {
      status,
      stdout,
      calls: readFileSync(calls, 'utf8').trim().split('\n'),
      installed: readFileSync(join(dir, 'Applications/Crafterm.app/version'), 'utf8')
    }
  }

  describe.each([['/bin/zsh'], ['/bin/bash']])('in %s', (shell) => {
    it('replaces, registers and opens the app once the old one has ended', () => {
      const dest = join(dir, 'Applications/Crafterm.app')
      const { status, calls, installed } = update(shell, { checks: 2 })
      const check = `pgrep -a -f ^${dest}/Contents/MacOS/Crafterm( |$)`
      expect(calls).toEqual([check, 'sleep 1', check, 'sleep 1', check, `lsregister -f ${dest}`, `open ${dest}`])
      expect([status, installed]).toEqual([0, 'new'])
    })

    it.each([
      ['does not end', { checks: 1000 }, 60],
      ['cannot be looked for', { last: 3 }, 0]
    ])('leaves the installed app alone when the old one %s', (_name, options, waited) => {
      const { status, stdout, calls, installed } = update(shell, options)
      expect([status, installed]).toEqual([1, 'old'])
      expect(stdout).toContain('The installed app was left as it is.')
      expect(calls.filter((call) => call.startsWith('sleep'))).toHaveLength(waited)
      expect(calls.filter((call) => !/^(pgrep|sleep) /.test(call))).toEqual([])
    }, 30_000)

    it('opens the app also when it could not be registered', () => {
      expect(update(shell, { registered: 1 }).calls.at(-1)).toMatch(/^open /)
    })

    it('says so when there is no build', () => {
      rmSync(join(dir, 'dist'), { recursive: true })
      const { status, stdout, installed } = update(shell)
      expect([status, stdout, installed]).toEqual([1, 'built app not found under dist/\n', 'old'])
    })
  })
})

describe('golden: zsh one-liners are byte-identical to their old inline forms', () => {
  it('ide-open.sh.tmpl matches `${cmd} ${shq(path)}`', () => {
    const cmd = 'code'
    const path = '/a/b c.md'
    expect(loadScript(TEMPLATES, 'ide-open.sh.tmpl', { cmd, path: shq(path) })).toBe(`${cmd} ${shq(path)}`)
  })

  it('deploy-run.sh.tmpl matches `${cmd} > ${shq(log)} 2>&1`', () => {
    const cmd = 'run-crafterm-deploy'
    const log = '/tmp/deploy.log'
    expect(loadScript(TEMPLATES, 'deploy-run.sh.tmpl', { cmd, log: shq(log) })).toBe(`${cmd} > ${shq(log)} 2>&1`)
  })

  it('markdown-open.sh.tmpl matches `markdown ${shq(path)}`', () => {
    const path = '/notes/plan.md'
    expect(loadScript(TEMPLATES, 'markdown-open.sh.tmpl', { path: shq(path) })).toBe(`markdown ${shq(path)}`)
  })
})

describe('golden: claude shim files are byte-identical to the old setupShellIntegration', () => {
  // Replica of the old inline construction (sourceUser + assembled content).
  const sourceUser = (name: string): string =>
    `[ -f "\${USER_ZDOTDIR:-$HOME}/${name}" ] && source "\${USER_ZDOTDIR:-$HOME}/${name}"\n`

  it('.zshenv', () => {
    const expected =
      'CRAFTERM_ZDOTDIR="$ZDOTDIR"\n' +
      ': "${USER_ZDOTDIR:=$HOME}"\n' +
      sourceUser('.zshenv') +
      'ZDOTDIR="$CRAFTERM_ZDOTDIR"\n'
    expect(loadScript(TEMPLATES, 'claude-shim.zshenv.tmpl')).toBe(expected)
  })

  it('.zprofile', () => {
    expect(loadScript(TEMPLATES, 'claude-shim.zprofile.tmpl')).toBe(sourceUser('.zprofile'))
  })

  it('.zshrc (preexec + chpwd hooks, escaped dirs interpolated)', () => {
    const cmdDir = '/Users/me/.crafterm/last-cmd'
    const cwdDir = '/Users/me/.crafterm/pane-cwd'
    const expected =
      sourceUser('.zshrc') +
      'if [ -n "$CRAFTERM_PANE_ID" ]; then\n' +
      `  crafterm_preexec() { print -r -- "$1" > "${cmdDir}/$CRAFTERM_PANE_ID" 2>/dev/null }\n` +
      '  typeset -ag preexec_functions\n' +
      '  preexec_functions+=(crafterm_preexec)\n' +
      `  crafterm_chpwd() { print -r -- "$PWD" > "${cwdDir}/$CRAFTERM_PANE_ID" 2>/dev/null }\n` +
      '  typeset -ag chpwd_functions\n' +
      '  chpwd_functions+=(crafterm_chpwd)\n' +
      '  crafterm_chpwd\n' +
      'fi\n' +
      'ZDOTDIR="${USER_ZDOTDIR:-$HOME}"\n'
    expect(loadScript(TEMPLATES, 'claude-shim.zshrc.tmpl', { cmdDir, cwdDir })).toBe(expected)
  })
})
