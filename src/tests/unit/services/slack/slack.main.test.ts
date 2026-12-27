import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { TOKEN } from './fake-slack'

type Handler = (payload?: unknown) => unknown

const handlers = vi.hoisted(() => new Map<string, Handler>())
const emitted = vi.hoisted(() => [] as unknown[])
const keychain = vi.hoisted(() => ({ isAvailable: vi.fn(() => true), decrypt: vi.fn() }))

vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, webContents: { isDestroyed: () => false } }]
  },
  safeStorage: {
    isEncryptionAvailable: () => keychain.isAvailable(),
    encryptString: (s: string) => Buffer.from(s, 'utf8').map((b) => b ^ 0x5a),
    decryptString: (b: Buffer) => (keychain.decrypt(), Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8'))
  }
}))
vi.mock('node-pty', () => ({ spawn: vi.fn() }))
vi.mock('@services/channels.main', async () => {
  const { Channel } = await import('@services/channels')
  return {
    Channel,
    handle: (channel: string, fn: Handler) => handlers.set(channel, fn),
    on: () => {},
    emit: (_wc: unknown, ...args: unknown[]) => emitted.push(args)
  }
})

// Where a packaged app finds the template of the hook script.
Object.assign(process, { resourcesPath: join(process.cwd(), 'src/resources') })

const { SlackController } = await import('@services/slack/slack.main')
const { SecretsController } = await import('@services/secrets/secrets.main')
const { findTranscript } = await import('@services/claude/claude.utils')

function call(channel: string, payload?: unknown): unknown {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`no handler for ${channel}`)
  return handler(payload)
}

let dir = ''
let controller: InstanceType<typeof SlackController>
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'slack-main-'))
  vi.stubEnv('CRAFTERM_STATE_DIR', dir)
  vi.stubEnv('CRAFTERM_CLAUDE_DIR', join(dir, 'projects'))
  vi.stubEnv('HOME', dir) // Claude's settings are looked up there
  handlers.clear()
  vi.clearAllMocks()
  emitted.length = 0
  controller = new SlackController()
  controller.register()
  new SecretsController().register()
})
afterEach(() => {
  controller.dispose()
  vi.unstubAllEnvs()
})

describe('the bot token over IPC', () => {
  it('is stored encrypted and only ever reported as set', async () => {
    call('slack:configure', { channelId: 'C0123456789', ownerId: 'U0OWNER01' })
    expect(call('slack:status')).toMatchObject({ hasToken: false, isReady: false })

    const answers = [call('slack:setToken', { token: ` ${TOKEN} ` }), call('slack:status')]
    expect(answers).toEqual([
      { ok: true },
      { hasToken: true, isReady: true, channelId: 'C0123456789', ownerId: 'U0OWNER01', isAnsweringPermissions: false, isStartingJobs: false, connectedPaneIds: [], pausedPaneIds: [] }
    ])
    expect(JSON.stringify([answers, emitted])).not.toContain(TOKEN)
    expect(emitted.length).toBeGreaterThan(0)

    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    expect(files.length).toBeGreaterThan(1)
    for (const file of files) expect(readFileSync(join(file.parentPath, file.name), 'utf8')).not.toContain(TOKEN)
  })

  it('refuses a value that is not a bot token', () => {
    expect(call('slack:setToken', { token: 'xapp-1-something-else' })).toEqual({ ok: false, error: 'invalid_token' })
    expect(call('slack:status')).toMatchObject({ hasToken: false })
  })

  it.each(['crafterm-slack', 'Crafterm-Slack', 'CRAFTERM-SLACK'])('cannot be reached through secrets:* as %s', (entryId) => {
    call('slack:setToken', { token: TOKEN })
    expect(call('secrets:get', { entryId, key: 'bot-token' })).toBeNull()
    expect(call('secrets:set', { entryId, key: 'bot-token', value: 'x' })).toMatchObject({ ok: false })
    expect(call('secrets:delete', { entryId })).toMatchObject({ ok: false })
    expect(call('slack:status')).toMatchObject({ hasToken: true })
  })

  it('M1: is not decrypted, and the Keychain not asked, to report the status', () => {
    call('slack:status')
    expect(keychain.isAvailable).not.toHaveBeenCalled()
    call('slack:setToken', { token: TOKEN })
    keychain.isAvailable.mockClear()
    expect(call('slack:status')).toMatchObject({ hasToken: true })
    expect(keychain.isAvailable).not.toHaveBeenCalled()
    expect(keychain.decrypt).not.toHaveBeenCalled()
  })

  it('L3: can be removed', async () => {
    call('slack:setToken', { token: TOKEN })
    expect(await call('slack:removeToken')).toEqual({ ok: true })
    expect(call('slack:status')).toMatchObject({ hasToken: false })
  })

  it('leaves every other secret as it was', () => {
    call('secrets:set', { entryId: 'db-1', key: 'password', value: 'pw' })
    expect(call('secrets:get', { entryId: 'db-1', key: 'password' })).toBe('pw')
  })
})

describe('answering permission prompts from Slack', () => {
  const settingsPath = (): string => join(dir, '.claude', 'settings.json')
  const socketPath = (): string => join(dir, 'run', 'permission.sock')
  const turn = (isOn: boolean): unknown => call('slack:setPermissionAnswers', { isOn })
  const isOn = (): boolean => (call('slack:status') as { isAnsweringPermissions: boolean }).isAnsweringPermissions
  const OTHER = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mkdirSync(join(dir, '.claude'))
    writeFileSync(settingsPath(), JSON.stringify(OTHER))
    call('slack:setToken', { token: TOKEN })
  })
  const settings = (): unknown => JSON.parse(readFileSync(settingsPath(), 'utf8'))

  it('is off, and turning it on and off opens the socket and changes only our entry', async () => {
    expect([isOn(), existsSync(socketPath())]).toEqual([false, false])
    expect(await turn(true)).toEqual({ ok: true })
    expect([isOn(), existsSync(socketPath())]).toEqual([true, true])
    expect(settings()).toMatchObject({ hooks: { ...OTHER.hooks, PermissionRequest: [{}] } })

    expect(await turn(false)).toEqual({ ok: true })
    await vi.waitFor(() => expect(existsSync(socketPath())).toBe(false))
    expect([isOn(), settings()]).toEqual([false, OTHER])
  })

  it('goes on after a restart, and removing the token turns it off', async () => {
    await turn(true)
    controller.dispose()
    await vi.waitFor(() => expect(existsSync(socketPath())).toBe(false))
    controller = new SlackController()
    controller.register()
    await vi.waitFor(() => expect(existsSync(socketPath())).toBe(true))

    expect(await call('slack:removeToken')).toEqual({ ok: true })
    expect([isOn(), settings()]).toEqual([false, OTHER])
  })

  it('stays off without a token', async () => {
    await call('slack:removeToken')
    expect(await turn(true)).toEqual({ ok: false, error: 'no_token' })
    expect([isOn(), settings()]).toEqual([false, OTHER])
  })

  it('stays off when Claude settings are broken, and leaves them as they are', async () => {
    writeFileSync(settingsPath(), '{ broken')
    expect(await turn(true)).toEqual({ ok: false, error: 'claude_settings_broken' })
    expect([isOn(), readFileSync(settingsPath(), 'utf8')]).toEqual([false, '{ broken'])
    await vi.waitFor(() => expect(existsSync(socketPath())).toBe(false))
  })

  it('stays off when the socket cannot be opened', async () => {
    writeFileSync(join(dir, 'run'), '')
    expect(await turn(true)).toEqual({ ok: false, error: 'permission_socket' })
    expect([isOn(), settings()]).toEqual([false, OTHER])
    rmSync(join(dir, 'run'))
  })

  it('is off at once even when the entry cannot be taken out', async () => {
    await turn(true)
    writeFileSync(settingsPath(), readFileSync(settingsPath(), 'utf8') + '}')
    expect(await turn(false)).toEqual({ ok: false, error: 'claude_settings_broken' })
    expect(isOn()).toBe(false)
  })

  it('does not turn a removed token into an error over a broken file without our entry', async () => {
    writeFileSync(settingsPath(), '{ broken')
    expect(await call('slack:removeToken')).toEqual({ ok: true })
    expect(call('slack:status')).toMatchObject({ hasToken: false })
    expect(readFileSync(settingsPath(), 'utf8')).toBe('{ broken')
  })
})

describe('starting sessions from Slack', () => {
  const turn = (isOn: boolean): unknown => call('slack:setJobStarts', { isOn })
  const isOn = (): boolean => (call('slack:status') as { isStartingJobs: boolean }).isStartingJobs

  it('is off, needs a token, outlives a restart and goes with the token', async () => {
    expect(isOn()).toBe(false)
    expect(turn(true)).toEqual({ ok: false, error: 'no_token' })
    call('slack:setToken', { token: TOKEN })
    expect(turn(true)).toEqual({ ok: true })
    controller.dispose()
    controller = new SlackController()
    controller.register()
    expect(isOn()).toBe(true)
    expect(await call('slack:removeToken')).toEqual({ ok: true })
    expect(isOn()).toBe(false)
  })
})

describe('findTranscript', () => {
  it('finds a session in any project dir and takes no path as an id', () => {
    expect(findTranscript('abc-1')).toBeNull()
    mkdirSync(join(dir, 'projects', '-w-proj'), { recursive: true })
    const path = join(dir, 'projects', '-w-proj', 'abc-1.jsonl')
    writeFileSync(path, '')
    expect(findTranscript('abc-1')).toBe(path)
    expect(findTranscript('../-w-proj/abc-1')).toBeNull()
  })
})
