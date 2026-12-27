import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

type Handler = (payload?: unknown) => unknown
const handlers = vi.hoisted(() => new Map<string, Handler>())

vi.mock('electron', () => ({ app: { isPackaged: true }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('node-pty', () => ({ spawn: vi.fn() }))
vi.mock('@services/channels.main', async () => {
  const { Channel } = await import('@services/channels')
  return { Channel, handle: (channel: string, fn: Handler) => handlers.set(channel, fn), on: () => {}, emit: () => {} }
})

const { SessionCloseController } = await import('@services/session-close/session-close.main')

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'session-close-main-'))
  vi.stubEnv('CRAFTERM_STATE_DIR', dir)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

describe('SessionCloseController', () => {
  it('clears its own folder at the start, and decides nothing that no session asked for', () => {
    mkdirSync(join(dir, 'session-close'))
    writeFileSync(join(dir, 'session-close', 'pane-1'), '{"v":1,"at":1}')
    writeFileSync(join(dir, 'other'), '')
    const slack = { transcriptOf: () => null, isSettled: () => true, sessionClosed: vi.fn() }
    const controller = new SessionCloseController(slack)
    controller.register()
    expect(readdirSync(join(dir, 'session-close'))).toEqual([])
    expect(existsSync(join(dir, 'other'))).toBe(true)
    const tab = { paneStableId: 'pane-1', otherPaneIds: [], hasOpenWork: false }
    expect(handlers.get('sessionClose:decide')?.(tab)).toBe('drop')
    expect(slack.sessionClosed).not.toHaveBeenCalled()
    controller.dispose()
  })
})
