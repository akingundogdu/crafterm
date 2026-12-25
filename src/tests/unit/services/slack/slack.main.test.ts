import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { TOKEN } from './fake-slack'

type Handler = (payload?: unknown) => unknown

const handlers = vi.hoisted(() => new Map<string, Handler>())
const emitted = vi.hoisted(() => [] as unknown[])
const keychain = vi.hoisted(() => ({ isAvailable: vi.fn(() => true), decrypt: vi.fn() }))

vi.mock('electron', () => ({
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
      { hasToken: true, isReady: true, channelId: 'C0123456789', ownerId: 'U0OWNER01', connectedPaneIds: [], pausedPaneIds: [] }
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
