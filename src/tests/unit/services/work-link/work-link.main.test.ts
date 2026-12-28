import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

type Handler = (payload?: unknown, event?: unknown) => unknown
const handlers = vi.hoisted(() => new Map<string, Handler>())
const system = vi.hoisted(() => ({
  openUrl: (_event: { preventDefault: () => void }, _address: string): void => {},
  ready: (): void => {},
  whenReady: Promise.resolve()
}))
const sendToRenderer = vi.hoisted(() => vi.fn())
const placeForJob = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    on: (name: string, fn: typeof system.openUrl) => {
      if (name === 'open-url') system.openUrl = fn
    },
    whenReady: () => system.whenReady
  }
}))
vi.mock('@services/channels.main', async () => {
  const { Channel } = await import('@services/channels')
  return { Channel, handle: (channel: string, fn: Handler) => handlers.set(channel, fn), on: () => {}, emit: () => {} }
})
vi.mock('@core/services/terminal.manager/terminal.manager.service', () => ({
  sendToRenderer,
  terminalOfPane: () => null,
  isDraining: () => false
}))
vi.mock('@services/slack/slack-job-repo.service', () => ({ placeForJob }))

const { WorkLinkController } = await import('@services/work-link/work-link.main')

const REF = '3f2b8c1e-0d4a-4f6b-9a7c-1234567890ab'
const LINK = `crafterm://work/MPW-105?ref=${REF}`
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const call = (name: string, payload?: unknown, event?: unknown): unknown => handlers.get(`workLink:${name}`)?.(payload, event)

let dir = ''
let main: { webContents: object } | null
let controller: InstanceType<typeof WorkLinkController>
const slack = { jobSessions: () => ({ starting: 0, running: 0 }), jobPanes: () => ({ starting: [], running: [] }), heed: vi.fn() }
const windows = { getMain: () => main, create: vi.fn(), show: vi.fn() }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'work-link-main-'))
  vi.stubEnv('CRAFTERM_STATE_DIR', dir)
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.clearAllMocks()
  system.whenReady = new Promise((resolve) => (system.ready = resolve))
  main = null
  controller = new WorkLinkController(slack, windows)
})
afterEach(() => {
  controller.dispose()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('WorkLinkController', () => {
  it('has Slack count its sessions', () => {
    expect(slack.heed.mock.calls).toEqual([[expect.objectContaining({ sessions: expect.any(Function), isTicketOpen: expect.any(Function) })]])
    expect(slack.heed.mock.calls[0][0].sessions()).toEqual({ starting: 0, running: 0 })
  })

  it('takes the link that starts the app, once the app and its window are ready', async () => {
    controller.register()
    call('setAllowed', { isAllowed: true })
    const preventDefault = vi.fn()
    system.openUrl({ preventDefault }, LINK)
    await flush()
    expect(preventDefault).toHaveBeenCalled()
    expect(windows.create).not.toHaveBeenCalled()
    main = { webContents: {} }
    system.ready()
    await flush()
    expect([windows.create.mock.calls.length, sendToRenderer.mock.calls]).toEqual([0, []])
    call('ready', undefined, { sender: main.webContents })
    expect(sendToRenderer.mock.calls).toEqual([['workLink:start', { ref: REF, paneStableIds: [] }]])
  })

  it('opens a window that was closed, and waits until that one listens', async () => {
    controller.register()
    call('setAllowed', { isAllowed: true })
    call('ready', undefined, { sender: {} })
    system.ready()
    system.openUrl({ preventDefault: () => {} }, LINK)
    await flush()
    expect(windows.create).toHaveBeenCalledTimes(1)
    main = { webContents: {} }
    expect(sendToRenderer).not.toHaveBeenCalled()
  })

  it('keeps its prompts apart from those of Slack, and names the terminals that Claude linked', async () => {
    mkdirSync(join(dir, 'slack-jobs'))
    mkdirSync(join(dir, 'work-links'))
    mkdirSync(join(dir, 'pm-ticket'))
    writeFileSync(join(dir, 'slack-jobs', 'theirs.txt'), '')
    writeFileSync(join(dir, 'work-links', 'left.txt'), '')
    const id = '11111111-1111-4111-8111-111111111111'
    for (const [pane, key] of [['a', 'MPW-105'], ['b', 'MPW-10']]) {
      writeFileSync(join(dir, 'pm-ticket', pane), JSON.stringify({ key, taskId: id, projectId: id, release: null }))
    }
    controller.register()
    expect([existsSync(join(dir, 'slack-jobs', 'theirs.txt')), readdirSync(join(dir, 'work-links'))]).toEqual([true, []])

    call('setAllowed', { isAllowed: true })
    main = { webContents: {} }
    call('ready', undefined, { sender: main.webContents })
    system.ready()
    system.openUrl({ preventDefault: () => {} }, LINK)
    await flush()
    expect(sendToRenderer.mock.calls).toEqual([['workLink:start', { ref: REF, paneStableIds: ['a'] }]])
    placeForJob.mockResolvedValue({ path: '/r', base: 'abc' })
    const place = await call('prepare', { ref: REF, projectPaths: ['/r'] })
    const { promptFile } = place as { promptFile: string }
    expect(promptFile.startsWith(join(dir, 'work-links'))).toBe(true)
    expect(readFileSync(promptFile, 'utf8')).toContain('MPW-105')
  })
})
