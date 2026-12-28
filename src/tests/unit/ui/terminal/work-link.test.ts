// @vitest-environment happy-dom
import { beforeEach, describe, it, expect, vi } from 'vitest'

const state = vi.hoisted(() => ({ tree: [] as unknown[] }))
const panes = vi.hoisted(() => new Map<string, unknown>())
const poppedOut = vi.hoisted(() => new Set<string>())
const terminalService = vi.hoisted(() => ({ popoutFocus: vi.fn() }))
const settings = vi.hoisted(() => ({
  workStatuses: [
    { id: 'progress', title: 'In progress', color: '#f59e0b', action: 'unload' },
    { id: 'u1', title: 'Tamamlandı', color: '#22c55e' }
  ]
}))
const pushNotification = vi.hoisted(() => vi.fn())
const commands = vi.hoisted(() => ({ createWorktreeInTerminal: vi.fn(), setTabWorkStatus: vi.fn(), selectPane: vi.fn(), selectPage: vi.fn(), flash: vi.fn() }))
const promptUnasked = vi.hoisted(() => vi.fn())
const workLinkService = vi.hoisted(() => ({
  prepare: vi.fn(), opened: vi.fn(), shown: vi.fn(), answer: vi.fn(), ready: vi.fn(), onStart: vi.fn(), onAsk: vi.fn(), onReveal: vi.fn(), onFailed: vi.fn()
}))
vi.mock('@views/state/spine', () => ({ state, panes, poppedOut, pushNotification, settings }))
vi.mock('@views/commands/commands', () => commands)
vi.mock('@views/components/dialog/confirm', () => ({ promptUnasked }))
vi.mock('@services', () => ({ terminalService, workLinkService }))

const { listenForWorkLinks, onWorkLinkAsk, onWorkLinkFailed, onWorkLinkStart } = await import('@views/terminal/work-link')

const START = { ref: 'r1', paneStableIds: ['s1'] }
const PLACE = { path: '/r/web', base: 'abc', branch: 'MPW-105-a1b2c3', title: 'MPW-105', paneStableId: 'new', promptFile: '/state/new.txt' }
const leaf = (stableId: string, claude = true): unknown => ({ type: 'leaf', stableId, claude })
const tab = (id: string, page: object, over = {}): unknown => ({ kind: 'tab', id, title: id, activePageId: `${id}-p`, pages: [{ id: `${id}-p`, title: '1', root: { type: 'leaf', paneId: '' }, ...page }], ...over })
const project = (children: unknown[] = []): unknown => ({ kind: 'project', id: 'web', name: 'web', path: '/r/web', children, supportWorktree: true })

beforeEach(() => {
  vi.clearAllMocks()
  panes.clear()
  poppedOut.clear()
  state.tree = [project()]
  workLinkService.prepare.mockResolvedValue(PLACE)
  commands.createWorktreeInTerminal.mockResolvedValue({ nodeId: 'n', existed: false })
})

describe('onWorkLinkStart', () => {
  it('opens a new worktree in the background, in progress, with the prompt in a file', async () => {
    commands.createWorktreeInTerminal.mockImplementation(async (opts) => {
      opts.onOpened({ tabId: 't1', paneId: 'p', isBackground: true })
      return { nodeId: 'n', existed: false }
    })
    await onWorkLinkStart(START)
    expect(workLinkService.prepare).toHaveBeenCalledWith('r1', ['/r/web'])
    const [opts] = commands.createWorktreeInTerminal.mock.calls[0]
    expect(opts).toMatchObject({ repoRoot: '/r/web', branch: 'MPW-105-a1b2c3', base: 'abc', title: 'MPW-105', claudePromptFile: '/state/new.txt', paneStableId: 'new', isNewOnly: true })
    expect(opts.isBackground()).toBe(true)
    expect(commands.setTabWorkStatus.mock.calls).toEqual([['t1', 'progress']])
    expect(workLinkService.opened).toHaveBeenCalledWith('r1', true)
  })

  it('shows the open session of the ticket instead', async () => {
    panes.set('p1', { id: 'p1', stableId: 's1' })
    state.tree = [project([tab('t1', { root: { type: 'leaf', paneId: 'p1' } })])]
    await onWorkLinkStart(START)
    expect(commands.selectPane).toHaveBeenCalledWith('p1')
    expect(workLinkService.shown).toHaveBeenCalledWith('r1', false)
    expect(workLinkService.prepare).not.toHaveBeenCalled()
  })

  it('loads a session that is not loaded', async () => {
    const dormantRoot = { type: 'split', dir: 'row', sizes: [1, 1], children: [leaf('other'), leaf('s1')] }
    state.tree = [project([tab('t1', { unloaded: true, dormantRoot })])]
    await onWorkLinkStart(START)
    expect(commands.selectPage).toHaveBeenCalledWith('t1', 't1-p')
    expect(workLinkService.shown).toHaveBeenCalledWith('r1', false)
  })

  it('raises the window of a session that is popped out', async () => {
    panes.set('p1', { id: 'p1', stableId: 's1' })
    poppedOut.add('p1')
    state.tree = [project([tab('t1', { root: { type: 'leaf', paneId: 'p1' } })])]
    await onWorkLinkStart(START)
    expect(terminalService.popoutFocus).toHaveBeenCalledWith('p1')
    expect(workLinkService.shown).toHaveBeenCalledWith('r1', true)
    expect(commands.selectPane).not.toHaveBeenCalled()
  })

  it.each([
    ['marked as done', { root: { type: 'leaf', paneId: 'p1' } }, { markedStatus: 'u1' }],
    ['marked as done and not loaded', { dormantRoot: leaf('s1') }, { markedStatus: 'u1' }],
    ['without Claude and not loaded', { dormantRoot: leaf('s1', false) }, {}]
  ])('takes no terminal for the session that is %s', async (_name, page, over) => {
    panes.set('p1', { id: 'p1', stableId: 's1' })
    state.tree = [project([tab('t1', page, over)])]
    await onWorkLinkStart(START)
    expect(workLinkService.shown).not.toHaveBeenCalled()
    expect(workLinkService.prepare).toHaveBeenCalled()
  })

  it('takes an archived session for closed', async () => {
    state.tree = [project([tab('t1', { dormantRoot: leaf('s1') }, { status: 'archived' })])]
    await onWorkLinkStart(START)
    expect(workLinkService.shown).not.toHaveBeenCalled()
    expect(workLinkService.prepare).toHaveBeenCalled()
  })

  it('opens nothing when main refuses, and tells main when the worktree failed', async () => {
    workLinkService.prepare.mockResolvedValueOnce(null)
    await onWorkLinkStart(START)
    expect(commands.createWorktreeInTerminal).not.toHaveBeenCalled()
    commands.createWorktreeInTerminal.mockRejectedValueOnce(new Error('x'))
    await onWorkLinkStart(START)
    expect(workLinkService.opened.mock.calls).toEqual([['r1', false]])
  })
})

describe('the question', () => {
  it('is shown once however often main asks, and its answer goes to main', async () => {
    let answer = (_isAllowed: boolean | null): void => {}
    promptUnasked.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const asked = onWorkLinkAsk({ key: 'MPW-105' })
    await onWorkLinkAsk({ key: 'MPW-105' })
    expect(promptUnasked.mock.calls).toEqual([[expect.objectContaining({ confirmText: 'Always allow', cancelText: 'Not now', message: expect.stringContaining('MPW-105') })]])
    answer(true)
    await asked
    const again = onWorkLinkAsk({ key: 'MPW-106' })
    answer(null)
    await again
    expect(workLinkService.answer.mock.calls).toEqual([[true], [null]])
  })
})

describe('the window', () => {
  it('says what failed', () => {
    onWorkLinkFailed({ key: 'MPW-105', reason: 'unknown_repo' })
    expect(pushNotification).toHaveBeenCalledWith('', 'MPW-105', 'Ticket', expect.stringContaining('No project in the sidebar'))
    expect(commands.flash).toHaveBeenCalledWith(expect.stringContaining('MPW-105'))
  })

  it('tells main that it listens after it does', () => {
    listenForWorkLinks()
    const { onStart, onAsk, onReveal, onFailed, ready } = workLinkService
    for (const listen of [onStart, onAsk, onReveal, onFailed]) {
      expect(listen.mock.invocationCallOrder[0]).toBeLessThan(ready.mock.invocationCallOrder[0])
    }
  })
})
