import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { installHook, uninstallHook, type PermissionHookPaths } from '@services/slack/slack-permission-hook.service'

// Runs when the new settings were written beside the old ones, before they take their place.
const onNewFile = vi.hoisted(() => ({ run: (): void => {} }))
vi.mock('fs', async (original) => {
  const fs = await original<typeof import('fs')>()
  const writeFileSync = (...args: Parameters<typeof fs.writeFileSync>): void => {
    fs.writeFileSync(...args)
    if (String(args[0]).endsWith('.crafterm-tmp')) onNewFile.run()
  }
  return { ...fs, default: fs, writeFileSync }
})

// Always in a temp home: the real ~/.claude is never touched.
let home: string
let paths: PermissionHookPaths
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'slack-hook-'))
  mkdirSync(join(home, '.claude'))
  paths = {
    settingsPath: join(home, '.claude', 'settings.json'),
    binDir: join(home, 'state', 'bin'),
    scriptSource: join(process.cwd(), 'src/resources/runtime/templates/slack-permission-hook.sh.tmpl')
  }
})
afterEach(() => {
  onNewFile.run = () => {}
  rmSync(home, { recursive: true, force: true })
})

const read = (): string => readFileSync(paths.settingsPath, 'utf8')
const own = (): unknown => ({
  hooks: [{ type: 'command', command: 'sh "' + join(paths.binDir, 'slack-permission-hook.sh') + '"', timeout: 43200 }]
})

const OTHERS = {
  model: 'opus',
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
    PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine' }] }]
  },
  env: { A: '1' }
}

describe('the permission hook in the settings of Claude Code', () => {
  it('is added beside every other hook and taken out again, to the byte', () => {
    const before = JSON.stringify(OTHERS, null, 4) // no line end, four spaces
    writeFileSync(paths.settingsPath, before)
    expect(installHook(paths)).toBeNull()
    const { PermissionRequest } = OTHERS.hooks
    expect(JSON.parse(read())).toEqual({ ...OTHERS, hooks: { ...OTHERS.hooks, PermissionRequest: [...PermissionRequest, own()] } })
    expect(read()).toMatch(/^\{\n {4}"model"/)
    expect(readFileSync(paths.settingsPath + '.crafterm-slack-backup', 'utf8')).toBe(before)
    expect(statSync(join(paths.binDir, 'slack-permission-hook.sh')).mode & 0o777).toBe(0o755)

    expect(uninstallHook(paths)).toBeNull()
    expect(read()).toBe(before)
  })

  it('is added once', () => {
    writeFileSync(paths.settingsPath, '{}\n')
    installHook(paths)
    const once = read()
    expect(installHook(paths)).toBeNull()
    expect(read()).toBe(once)
  })

  it('works without a settings file and without other hooks', () => {
    expect(uninstallHook(paths)).toBeNull()
    expect(existsSync(paths.settingsPath)).toBe(false)
    expect(installHook(paths)).toBeNull()
    expect(JSON.parse(read())).toEqual({ hooks: { PermissionRequest: [own()] } })
    expect(uninstallHook(paths)).toBeNull()
    expect(JSON.parse(read())).toEqual({})
  })

  it('leaves a hook the user put into the same group', () => {
    installHook(paths)
    const settings = JSON.parse(read())
    settings.hooks.PermissionRequest[0].hooks.push({ type: 'command', command: 'mine' })
    writeFileSync(paths.settingsPath, JSON.stringify(settings))
    uninstallHook(paths)
    expect(JSON.parse(read())).toEqual({ hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: 'mine' }] }] } })
  })

  it('writes nothing on removal when the entry is not there', () => {
    const before = '{"hooks":{"PermissionRequest":[]}}'
    writeFileSync(paths.settingsPath, before)
    expect(uninstallHook(paths)).toBeNull()
    expect(read()).toBe(before)
  })

  it.each(['{ "hooks": ', '[]', '{"hooks":[]}', '{"hooks":{"PermissionRequest":{}}}'])('leaves the broken file %s untouched', (broken) => {
    writeFileSync(paths.settingsPath, broken)
    expect(installHook(paths)).toBe('claude_settings_broken')
    expect(uninstallHook(paths)).toBeNull() // nothing of ours is in it
    expect(read()).toBe(broken)
    expect(readdirSync(join(home, '.claude'))).toEqual(['settings.json'])
  })

  it('is reported when it is in a broken file, which stays as it is', () => {
    installHook(paths)
    const broken = read() + '}'
    writeFileSync(paths.settingsPath, broken)
    expect(uninstallHook(paths)).toBe('claude_settings_broken')
    expect(read()).toBe(broken)
  })

  it('keeps the first backup', () => {
    writeFileSync(paths.settingsPath, '{"first":1}')
    installHook(paths)
    uninstallHook(paths)
    writeFileSync(paths.settingsPath, '{"second":2}')
    installHook(paths)
    expect(readFileSync(paths.settingsPath + '.crafterm-slack-backup', 'utf8')).toBe('{"first":1}')
  })

  it('leaves a symlink to a missing file alone', () => {
    symlinkSync(join(home, 'missing.json'), paths.settingsPath)
    expect(installHook(paths)).toBe('claude_settings_failed')
    expect(uninstallHook(paths)).toBeNull()
    expect(lstatSync(paths.settingsPath).isSymbolicLink()).toBe(true)
    expect(existsSync(join(home, 'missing.json'))).toBe(false)
  })

  it('starts over when the file changes while it is being replaced', () => {
    writeFileSync(paths.settingsPath, '{}')
    onNewFile.run = () => {
      onNewFile.run = () => {}
      writeFileSync(paths.settingsPath, '{"theirs":1}')
    }
    expect(installHook(paths)).toBeNull()
    expect(JSON.parse(read())).toEqual({ theirs: 1, hooks: { PermissionRequest: [own()] } })
  })

  it('gives up when the file keeps changing, and leaves the last change', () => {
    writeFileSync(paths.settingsPath, '{}')
    let count = 0
    onNewFile.run = () => writeFileSync(paths.settingsPath, JSON.stringify({ theirs: ++count }))
    expect(installHook(paths)).toBe('claude_settings_failed')
    expect(JSON.parse(read())).toEqual({ theirs: 3 })
    expect(readdirSync(join(home, '.claude')).some((name) => name.endsWith('.crafterm-tmp'))).toBe(false)
  })

  it('keeps the mode of the file and a symlink to it', () => {
    const real = join(home, 'dotfiles.json')
    writeFileSync(real, '{}\n')
    chmodSync(real, 0o600)
    symlinkSync(real, paths.settingsPath)
    expect(installHook(paths)).toBeNull()
    expect(lstatSync(paths.settingsPath).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ hooks: { PermissionRequest: [own()] } })
    expect(statSync(real).mode & 0o777).toBe(0o600)
  })
})
