import { execFileSync, spawn, type ChildProcess } from 'child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'fs'
import { connect, createServer, type Server, type Socket } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { PermissionCall } from '@services/slack/slack-permission.service'
import { PermissionSocket } from '@services/slack/slack-permission-socket.service'
import { permissionOutput } from '@services/slack/slack-permission.utils'

// The real hook script against a real socket in a temp state dir.
const TEMPLATE = join(process.cwd(), 'src/resources/runtime/templates/slack-permission-hook.sh.tmpl')
const ALLOW = permissionOutput({ isAllow: true, number: null, reason: '' })
const DENY = permissionOutput({ isAllow: false, number: null, reason: 'use "ls"\nşimdi' })
const INPUT = JSON.stringify({ tool_input: { command: 'echo "ışık"\n' } }, null, 2)

let dir: string
let path: string
let script: string
let calls: PermissionCall[]
let gone: number
let socket: PermissionSocket
const children: ChildProcess[] = []
const servers: Server[] = []

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  dir = mkdtempSync(join(tmpdir(), 'perm-'))
  path = join(dir, 'run', 'permission.sock')
  script = join(dir, 'bin', 'slack-permission-hook.sh')
  mkdirSync(join(dir, 'bin'))
  copyFileSync(TEMPLATE, script)
  calls = []
  gone = 0
  socket = new PermissionSocket((call) => {
    calls.push(call)
    call.onGone(() => gone++)
  })
})
afterEach(() => {
  socket.stop()
  for (const server of servers.splice(0)) server.close()
  for (const child of children.splice(0)) child.kill('SIGKILL')
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

interface Hook {
  child: ChildProcess
  ended: Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string }>
}

// Runs the command of the settings entry the way Claude Code does: through a shell.
function runHook(env: Record<string, string> = {}, input = INPUT): Hook {
  const names = { CRAFTERM_PERMISSION_SOCKET: path, CRAFTERM_PANE_ID: 'pane-1' }
  const child = spawn('sh "' + script + '"', { shell: true, env: { PATH: '/usr/bin:/bin', ...names, ...env } })
  children.push(child)
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.stdin.on('error', () => {}) // a hook that ends early does not read its input
  child.stdin.end(input)
  const ended = new Promise<Awaited<Hook['ended']>>((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
  })
  return { child, ended }
}

const SILENT = { code: 0, signal: null, stdout: '', stderr: '' }
const waitForCall = (count = 1): Promise<void> => vi.waitFor(() => expect(calls).toHaveLength(count), 5_000)

// Processes with this test's own temp dir in their command line.
function leftOver(): string {
  try {
    return execFileSync('/usr/bin/pgrep', ['-f', dir], { encoding: 'utf8' })
  } catch {
    return ''
  }
}

// Something else at the socket's place, which sends \`answer\` and closes.
async function serveInstead(answer: string): Promise<void> {
  mkdirSync(join(dir, 'run'), { recursive: true })
  const server = createServer((s) => s.once('data', () => s.end(answer)))
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(path, resolve))
}

describe('the hook script', () => {
  it.each([ALLOW, DENY])('hands the request over and prints the decision (%#)', async (output) => {
    expect(await socket.start(path)).toBe(true)
    const { ended } = runHook()
    await waitForCall()
    expect(calls[0]).toMatchObject({ paneStableId: 'pane-1', payload: INPUT })
    expect(calls[0].answer(output)).toBe(true)
    expect(calls[0].answer(ALLOW)).toBe(false) // exactly one answer
    expect(await ended).toEqual({ ...SILENT, stdout: output + '\n' })
  })

  it('hands over a large request whole', async () => {
    await socket.start(path)
    const input = JSON.stringify({ text: 'ş'.repeat(400_000) })
    const { ended } = runHook({}, input)
    await waitForCall()
    expect(calls[0].payload === input).toBe(true)
    calls[0].close()
    expect(await ended).toEqual(SILENT)
  })

  it('prints nothing when main closes without a decision', async () => {
    await socket.start(path)
    const { ended } = runHook()
    await waitForCall()
    calls[0].close()
    expect(await ended).toEqual(SILENT)
  })

  it('stays silent outside a pane, without a socket, and for the socket of another Crafterm', async () => {
    expect(await runHook().ended).toEqual(SILENT) // no socket
    await socket.start(path)
    expect(await runHook({ CRAFTERM_PERMISSION_SOCKET: '' }).ended).toEqual(SILENT)
    expect(await runHook({ CRAFTERM_PANE_ID: '' }).ended).toEqual(SILENT)
    script = join(dir, 'other', 'bin', 'hook.sh')
    mkdirSync(join(dir, 'other', 'bin'), { recursive: true })
    copyFileSync(TEMPLATE, script)
    expect(await runHook().ended).toEqual(SILENT)
    expect(calls).toEqual([])
  })

  it('stays silent when the connection is refused', async () => {
    mkdirSync(join(dir, 'run'))
    leaveStaleSocket()
    expect(await runHook().ended).toEqual(SILENT)
  })

  it.each([
    'yes\n',
    ALLOW, // cut off: no line end
    ALLOW + '\n' + ALLOW + '\n',
    ALLOW.replace('"allow"', '"allow","updatedPermissions":[]') + '\n',
    ALLOW.replace('"allow"', '"allow","updatedInput":{}') + '\n'
  ])('does not pass on a bad answer (%#)', async (answer) => {
    await serveInstead(answer)
    expect(await runHook().ended).toEqual(SILENT)
  })

  it.each(['SIGTERM', 'SIGINT', 'SIGKILL'] as const)('ends with %s and leaves no process behind', async (signal) => {
    await socket.start(path)
    const { child, ended } = runHook()
    await waitForCall()
    child.kill(signal)
    expect((await ended).stdout).toBe('')
    await vi.waitFor(() => expect(gone).toBe(1), 5_000)
    await vi.waitFor(() => expect(leftOver()).toBe(''), 5_000)
    expect(calls[0].answer(ALLOW)).toBe(false)
  })
})

// A socket file nobody listens on any more, as a crash leaves it.
function leaveStaleSocket(): void {
  const code = 'const s = require("net").createServer().listen(process.argv[1], () => process.kill(process.pid, "SIGKILL"))'
  try {
    execFileSync(process.execPath, ['-e', code, path])
  } catch {
    // it was killed, as intended
  }
  expect(existsSync(path)).toBe(true)
}

describe('the socket of main', () => {
  const open = (): Promise<Socket> =>
    new Promise((resolve) => {
      const client = connect(path, () => resolve(client))
      client.on('error', () => {})
    })
  const closed = (client: Socket): Promise<void> => new Promise((resolve) => client.once('close', () => resolve()))

  it('is open to this user only, and gone after stop', async () => {
    mkdirSync(join(dir, 'run'))
    chmodSync(join(dir, 'run'), 0o755)
    await socket.start(path)
    expect(statSync(join(dir, 'run')).mode & 0o777).toBe(0o700)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const { ended } = runHook()
    await waitForCall()
    socket.stop()
    expect(await ended).toEqual(SILENT)
    await vi.waitFor(() => expect(existsSync(path)).toBe(false))
  })

  it('replaces one left over from a crash', async () => {
    mkdirSync(join(dir, 'run'))
    leaveStaleSocket()
    expect(await socket.start(path)).toBe(true)
  })

  it('does not take over the one of a running instance', async () => {
    await socket.start(path)
    const other = new PermissionSocket(() => {})
    expect(await other.start(path)).toBe(false)
    other.stop()
    const { ended } = runHook()
    await waitForCall()
    calls[0].close()
    await ended
  })

  it('does not open at a path that is too long, or over a file that is no socket', async () => {
    expect(await socket.start(join(dir, 'x'.repeat(100), 'permission.sock'))).toBe(false)
    mkdirSync(join(dir, 'run'))
    writeFileSync(path, 'mine')
    expect(await socket.start(path)).toBe(false)
    expect(statSync(path).size).toBe(4)
  })

  it('is not left open when it is stopped while it opens', async () => {
    const starting = socket.start(path)
    socket.stop()
    expect(await starting).toBe(false)
    await vi.waitFor(() => expect(existsSync(path)).toBe(false))
  })

  it.each([
    'hello\n',
    'x'.repeat(200),
    '../pane 2\n{}',
    'pane-1 1048577\n',
    'pane-1 2\n{}extra',
    Buffer.concat([Buffer.from('pane-1 2\n'), Buffer.from([0xff, 0xfe])])
  ])('drops malformed input (%#)', async (data) => {
    await socket.start(path)
    const client = await open()
    const end = closed(client)
    client.write(data)
    await end
    expect(calls).toEqual([])
  })

  it('takes a request that arrives in pieces', async () => {
    await socket.start(path)
    const client = await open()
    for (const piece of ['pane', '-1 1', '0\n{"a"', ':"bc"}']) {
      client.write(piece)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await waitForCall()
    expect(calls[0].payload).toBe('{"a":"bc"}')
    client.destroy()
  })

  it('takes no more than 32 connections at once', async () => {
    await socket.start(path)
    const clients = await Promise.all(Array.from({ length: 32 }, open))
    const extra = await open()
    await closed(extra)
    expect(clients.every((c) => !c.destroyed)).toBe(true)
    for (const client of clients) client.destroy()
  })
})
