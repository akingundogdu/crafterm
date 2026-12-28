import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { spawn, type ChildProcess, type SpawnOptions } from 'child_process'
import { EventEmitter } from 'events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PmTicketService, panesOfTicket, type PmTicketServiceOptions } from '@services/pm-ticket/pm-ticket.service'
import type { PmTicketCreateRequest, PmTicketLink } from '@services/pm-ticket/pm-ticket.types'

const TASK_ID = '11111111-1111-4111-8111-111111111111'
const PROJECT_ID = '22222222-2222-4222-8222-222222222222'
const LINK: PmTicketLink = { key: 'ABC-42', taskId: TASK_ID, projectId: PROJECT_ID, release: '3.0.0' }
const SECRET = "the user's text $(touch pwned)"

const OUTPUT = JSON.stringify({
  type: 'result',
  is_error: false,
  structured_output: { ok: true, ...LINK, title: 'Add a screen', slug: 'add-a-screen', error: null }
})

let root: string
let service: PmTicketService
let spawned: { command: string; args: readonly string[]; options: SpawnOptions }[]

// Never the real command: every run goes through a stand-in shell script, while the
// recorded call shows what would have been started.
function serviceRunning(script: string, options: Partial<PmTicketServiceOptions> = {}): PmTicketService {
  const standIn = (command: string, args: readonly string[], spawnOptions: SpawnOptions) => {
    spawned.push({ command, args, options: spawnOptions })
    return spawn('/bin/sh', ['-c', script], spawnOptions)
  }
  service = new PmTicketService({ spawn: standIn as typeof spawn, drainMs: 200, killGraceMs: 300, ...options })
  return service
}

function request(over: Partial<PmTicketCreateRequest> = {}): PmTicketCreateRequest {
  return {
    cwd: root,
    request: SECRET,
    title: 'a screen',
    projectKey: 'ABC',
    base: 'main',
    ref: 'task-1',
    retrySince: null,
    ...over
  }
}

const waitFor = async (check: () => boolean, timeoutMs = 2000): Promise<void> => {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 20))
  }
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'crafterm-pm-ticket-'))
  spawned = []
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  service?.dispose()
  warn.mockRestore()
  rmSync(root, { recursive: true, force: true })
})

describe('PmTicketService.create', () => {
  it('returns the ticket, with the request on stdin and nothing of it on the command line', async () => {
    const seenInput = join(root, 'stdin.json')
    serviceRunning(`cat > '${seenInput}'; echo 'hello from zshrc'; printf '%s' '${OUTPUT}'`)

    const result = await service.create(request({ retrySince: '2026-01-02T03:04:05.000Z' }))

    expect(result).toEqual({ ok: true, ticket: { ...LINK, title: 'Add a screen', slug: 'add-a-screen' } })
    expect(JSON.parse(readFileSync(seenInput, 'utf8'))).toEqual({
      request: SECRET,
      title: 'a screen',
      projectKey: 'ABC',
      base: 'main',
      ref: 'task-1',
      retrySince: '2026-01-02T03:04:05.000Z',
      dryRun: false
    })
    const [call] = spawned
    expect(call.command).toBe('/bin/zsh')
    expect(call.args[0]).toBe('-lic')
    expect(call.args).toHaveLength(2)
    for (const mine of [SECRET, 'pwned', 'a screen', 'task-1', 'ABC', '2026-01-02']) {
      expect(call.args[1]).not.toContain(mine)
    }
    expect(call.options).toMatchObject({ cwd: root, detached: true })
  })

  it('gives claude exactly the intended arguments once zsh has read the script', async () => {
    // A stub named claude, alone on PATH beside the system dirs; no startup files (-f).
    const bin = join(root, 'bin')
    const argsFile = join(root, 'args')
    mkdirSync(bin)
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nprintf '%s' '${OUTPUT}'\n`)
    chmodSync(join(bin, 'claude'), 0o755)
    const throughZsh = (_command: string, args: readonly string[], options: SpawnOptions) =>
      spawn('/bin/zsh', ['-fc', args[1]], { ...options, env: { PATH: `${bin}:/usr/bin:/bin` } })
    service = new PmTicketService({ spawn: throughZsh as typeof spawn })

    expect((await service.create(request())).ok).toBe(true)

    const args = readFileSync(argsFile, 'utf8').trim().split('\n')
    expect(args).toHaveLength(19)
    expect(args.slice(0, 12)).toEqual([
      '-p',
      '/crafterm-ticket-create --headless',
      '--model',
      'haiku',
      '--effort',
      'low',
      '--no-session-persistence',
      '--permission-mode',
      'dontAsk',
      '--output-format',
      'json',
      '--json-schema'
    ])
    expect(JSON.parse(args[12]).required).toContain('key')
    expect(args.slice(13, 16)).toEqual(['--tools', 'Bash,Read', '--allowedTools'])
    expect(args[16]).toContain('Read(~/.claude/skills/pm-ticket/**)')
    expect(args.slice(17)).toEqual(['--disallowedTools', 'Edit,Write,Agent'])
  })

  it('does not hand a pane identity to the run', async () => {
    vi.stubEnv('CRAFTERM_PANE_ID', 'pane-1')
    try {
      serviceRunning(`printf '%s' '${OUTPUT}'`)
      await service.create(request())
      expect(Object.keys(spawned[0].options.env ?? {}).filter((name) => name.startsWith('CRAFTERM_'))).toEqual([])
      expect(spawned[0].options.env?.PATH).toBe(process.env.PATH)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('does not wait for a background job that keeps stdout open', async () => {
    const pidFile = join(root, 'job.pid')
    serviceRunning(`sleep 5 & echo $! > '${pidFile}'; printf '%s' '${OUTPUT}'`)
    const started = Date.now()

    expect((await service.create(request())).ok).toBe(true)

    expect(Date.now() - started).toBeLessThan(3000)
    process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL')
  })

  it('refuses a prefix that cannot start a ticket key, without running anything', async () => {
    serviceRunning('exit 0')
    expect(await service.create(request({ projectKey: 'my key' }))).toMatchObject({ ok: false, reason: 'invalid_request' })
    expect(spawned).toHaveLength(0)
  })

  it('refuses a project folder that is gone, without running anything', async () => {
    serviceRunning('exit 0')
    expect(await service.create(request({ cwd: join(root, 'gone') }))).toMatchObject({
      ok: false,
      reason: 'project_path'
    })
    expect(spawned).toHaveLength(0)
  })

  it('reports a shell that cannot start as spawn_failed', async () => {
    const broken = (_c: string, _a: readonly string[], options: SpawnOptions) => spawn('/nonexistent/shell', [], options)
    service = new PmTicketService({ spawn: broken as typeof spawn })
    expect(await service.create(request())).toMatchObject({ ok: false, reason: 'spawn_failed' })
  })

  it('reports a non-zero exit, and names a missing claude command', async () => {
    serviceRunning('exit 3')
    expect(await service.create(request())).toEqual({
      ok: false,
      reason: 'exit_code',
      message: 'The ticket run ended with an error. Exit code 3.'
    })
    serviceRunning('exit 127')
    expect(await service.create(request())).toMatchObject({
      reason: 'command_not_found',
      message: 'The claude command was not found.'
    })
  })

  it('prefers what Claude reported over its exit code, but never trusts a ticket from a failed run', async () => {
    const error = JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' })
    serviceRunning(`printf '%s' '${error}'; exit 1`)
    expect(await service.create(request())).toEqual({
      ok: false,
      reason: 'claude_error',
      message: 'Claude reported an error. Not logged in'
    })
    serviceRunning(`printf '%s' '${OUTPUT}'; exit 1`)
    expect(await service.create(request())).toMatchObject({ ok: false, reason: 'exit_code' })
  })

  it('reports unreadable output as bad_output', async () => {
    serviceRunning('echo not json')
    expect(await service.create(request())).toMatchObject({ ok: false, reason: 'bad_output' })
  })

  it('stops the run and everything it started on a timeout', async () => {
    const pidFile = join(root, 'child.pid')
    serviceRunning(`sleep 30 & echo $! > '${pidFile}'; wait`, { timeoutMs: 300 })

    expect(await service.create(request())).toMatchObject({ ok: false, reason: 'timeout' })

    const pid = Number(readFileSync(pidFile, 'utf8'))
    await waitFor(() => !isAlive(pid))
  })

  it('kills a run that ignores the polite stop', async () => {
    const pidFile = join(root, 'own.pid')
    serviceRunning(`trap '' TERM; echo $$ > '${pidFile}'; while :; do sleep 0.1; done`, { timeoutMs: 300 })

    expect(await service.create(request())).toMatchObject({ ok: false, reason: 'timeout' })

    const pid = Number(readFileSync(pidFile, 'utf8'))
    await waitFor(() => !isAlive(pid))
  })

  it('stops a run that floods stdout', async () => {
    const pidFile = join(root, 'flood.pid')
    serviceRunning(`echo $$ > '${pidFile}'; printf '%s' '${OUTPUT}'; echo; while :; do echo 0123456789; done`, {
      maxOutputBytes: 10_000
    })
    expect(await service.create(request())).toMatchObject({ ok: false, reason: 'bad_output' })
    const pid = Number(readFileSync(pidFile, 'utf8'))
    await waitFor(() => !isAlive(pid))
  })

  it('lets go of stdout once the run is finished', async () => {
    let child: ChildProcess | undefined
    const pidFile = join(root, 'holder.pid')
    const standIn = (_command: string, _args: readonly string[], options: SpawnOptions) => {
      child = spawn('/bin/sh', ['-c', `sleep 5 & echo $! > '${pidFile}'; printf '%s' '${OUTPUT}'`], options)
      return child
    }
    service = new PmTicketService({ spawn: standIn as typeof spawn, drainMs: 100 })
    expect((await service.create(request())).ok).toBe(true)
    expect(child?.stdout?.destroyed).toBe(true)
    process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL')
  })

  it('logs the ref with the key or the reason, and never the request', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    serviceRunning(`printf '%s' '${OUTPUT}'`)
    await service.create(request())
    serviceRunning('exit 3')
    await service.create(request())
    expect(info.mock.calls).toEqual([['[pm-ticket] created ABC-42 (ref task-1)']])
    expect(warn.mock.calls).toEqual([['[pm-ticket] create failed: exit_code (ref task-1)']])
    info.mockRestore()
  })
})

describe('PmTicketService link files', () => {
  let dir: string
  beforeEach(() => {
    dir = join(root, 'state', 'pm-ticket')
    service = new PmTicketService()
  })

  it('writes one JSON line for the pane, creating the dir and leaving no temp file', () => {
    expect(service.writeLink(dir, 'pane-1', LINK)).toBe(true)

    expect(readdirSync(dir)).toEqual(['pane-1'])
    const text = readFileSync(join(dir, 'pane-1'), 'utf8')
    expect(text.endsWith('}\n')).toBe(true)
    expect(text.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(text)).toEqual(LINK)
  })

  it('refuses an unsafe pane id and an invalid link', () => {
    for (const id of ['../escape', 'a/b', '.hidden', '']) expect(service.writeLink(dir, id, LINK)).toBe(false)
    expect(service.writeLink(dir, 'pane-1', { ...LINK, key: 'nope' })).toBe(false)
    expect(existsSync(dir)).toBe(false)
  })

  it('reads the links of the asked panes and skips malformed files', () => {
    service.writeLink(dir, 'pane-1', LINK)
    service.writeLink(dir, 'pane-2', LINK)
    writeFileSync(join(dir, 'pane-3'), '{"key":')

    expect(service.readLinks(dir, ['pane-1', 'pane-3', 'missing', '../pane-1'])).toEqual({ 'pane-1': LINK })
  })

  it('names the panes of a ticket', () => {
    expect(panesOfTicket(dir, LINK.key)).toEqual([])
    service.writeLink(dir, 'pane-1', LINK)
    service.writeLink(dir, 'pane-2', { ...LINK, key: 'ABC-4' })
    service.writeLink(dir, 'pane-3', LINK)
    writeFileSync(join(dir, 'pane-4'), LINK.key)
    expect(panesOfTicket(dir, LINK.key).sort()).toEqual(['pane-1', 'pane-3'])
  })

  it('reports a new, a rewritten, a broken and a removed link', async () => {
    const changes: [string, PmTicketLink | null][] = []
    expect(service.watchLinks(dir, (id, link) => changes.push([id, link]))).toBe(true)
    // macOS starts an fs.watch stream asynchronously: give it the head start the app has.
    await new Promise((r) => setTimeout(r, 150))

    service.writeLink(dir, 'pane-1', LINK)
    await waitFor(() => changes.length === 1)
    service.writeLink(dir, 'pane-1', { ...LINK, key: 'ABC-43' })
    await waitFor(() => changes.length === 2)
    writeFileSync(join(dir, 'pane-1'), 'broken')
    await waitFor(() => changes.length === 3)
    service.writeLink(dir, 'pane-1', LINK)
    await waitFor(() => changes.length === 4)
    rmSync(join(dir, 'pane-1'))
    await waitFor(() => changes.length === 5)

    expect(changes.map(([id]) => id)).toEqual(Array(5).fill('pane-1'))
    expect(changes.map(([, link]) => link?.key ?? null)).toEqual(['ABC-42', 'ABC-43', null, 'ABC-42', null])
  })

  it('ignores temp files and the links that were already there', async () => {
    mkdirSync(dir, { recursive: true })
    service.writeLink(dir, 'old-pane', LINK)
    const changes: string[] = []
    service.watchLinks(dir, (id) => changes.push(id))
    await new Promise((r) => setTimeout(r, 150))

    writeFileSync(join(dir, '.tmp.abc123'), JSON.stringify(LINK))
    service.writeLink(dir, 'pane-1', LINK)
    await waitFor(() => changes.length > 0)
    await new Promise((r) => setTimeout(r, 150))

    expect(changes).toEqual(['pane-1'])
  })

  describe('when the watcher breaks', () => {
    class FakeWatcher extends EventEmitter {
      close = vi.fn()
    }
    let opened: FakeWatcher[]
    // Opens a fake watcher; the opens listed in `failing` (0 = the first) throw instead.
    const fakeWatch = (failing: number[] = []) => {
      let count = 0
      return (() => {
        if (failing.includes(count++)) throw new Error('EMFILE')
        const watcher = new FakeWatcher()
        opened.push(watcher)
        return watcher
      }) as unknown as PmTicketServiceOptions['watch']
    }

    beforeEach(() => {
      opened = []
      vi.useFakeTimers()
    })
    afterEach(() => vi.useRealTimers())

    it('opens it again and reports what changed in between', () => {
      const changes: string[] = []
      service = new PmTicketService({ watch: fakeWatch(), reopenMs: 100 })
      service.watchLinks(dir, (id) => changes.push(id))
      opened[0].emit('error', new Error('gone'))
      expect(opened[0].close).toHaveBeenCalled()
      service.writeLink(dir, 'pane-1', LINK)

      vi.advanceTimersByTime(99)
      expect(opened).toHaveLength(1)
      vi.advanceTimersByTime(1)
      expect(opened).toHaveLength(2)
      expect(changes).toEqual(['pane-1'])
    })

    it('waits longer after each failure, up to the limit', () => {
      service = new PmTicketService({ watch: fakeWatch([0, 1, 2, 3]), reopenMs: 100, reopenMaxMs: 250 })
      expect(service.watchLinks(dir, () => {})).toBe(false)
      vi.advanceTimersByTime(100 + 200 + 250 + 249)
      expect(opened).toHaveLength(0)
      vi.advanceTimersByTime(1)
      expect(opened).toHaveLength(1)
    })

    it('stays closed after dispose', () => {
      service = new PmTicketService({ watch: fakeWatch(), reopenMs: 100 })
      service.watchLinks(dir, () => {})
      opened[0].emit('error', new Error('gone'))
      service.dispose()
      vi.advanceTimersByTime(10_000)
      expect(opened).toHaveLength(1)
    })
  })

  it('stops reporting after dispose', async () => {
    const changes: string[] = []
    service.watchLinks(dir, (id) => changes.push(id))
    service.dispose()
    service.writeLink(dir, 'pane-1', LINK)
    await new Promise((r) => setTimeout(r, 200))
    expect(changes).toEqual([])
  })
})
