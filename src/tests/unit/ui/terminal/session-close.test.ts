import { describe, it, expect, beforeEach, vi } from 'vitest'

const decide = vi.hoisted(() => vi.fn())
const commands = vi.hoisted(() => ({ setTabWorkStatus: vi.fn(), unloadTab: vi.fn(), unloadTabNow: vi.fn() }))
const spine = vi.hoisted(() => ({
  panes: new Map<string, unknown>(),
  codePanes: new Map<string, unknown>(),
  pushNotification: vi.fn(),
  requestSidebar: vi.fn(),
  settings: { workStatuses: undefined as unknown },
  state: { tree: [] as unknown[], activeTabId: 'other' }
}))
const save = vi.hoisted(() => vi.fn())

vi.mock('@services', () => ({ sessionCloseService: { decide } }))
vi.mock('@views/commands/commands', () => commands)
vi.mock('@views/state/spine', () => spine)
vi.mock('@repositories/persistence.service', () => ({ persistence: { save } }))

const { onSessionClose } = await import('@views/terminal/session-close')

const leaf = (paneId: string) => ({ type: 'leaf', paneId })
const page = { id: 'pg', title: 'Page 1', root: { type: 'split', dir: 'row', sizes: [1, 1, 1], children: [leaf('1'), leaf('2'), leaf('c')] } }
const tab = { kind: 'tab', id: 't1', name: 'x', pages: [page], activePageId: 'pg' }
const DONE = { id: 'fin', title: ' DONE ', color: '#22c55e', action: 'close' }

beforeEach(() => {
  vi.clearAllMocks()
  spine.state.tree = [tab]
  spine.state.activeTabId = 'other'
  spine.settings.workStatuses = [{ id: 'review', title: 'Review', color: '#22c55e' }, DONE]
  spine.panes.clear()
  spine.panes.set('1', { id: '1', stableId: 's1', title: 'Claude' })
  spine.panes.set('2', { id: '2', stableId: 's2' })
  spine.codePanes.clear()
  spine.codePanes.set('c', { isDirty: () => false })
  decide.mockResolvedValue('unload')
})

describe('onSessionClose', () => {
  it('marks the tab as done and unloads it in the background, without the action of the status', async () => {
    await onSessionClose('s1')
    expect(decide).toHaveBeenCalledWith({ paneStableId: 's1', otherPaneIds: ['s2'], hasOpenWork: false })
    expect(commands.setTabWorkStatus.mock.calls).toEqual([['t1', 'fin']])
    expect(commands.unloadTab).toHaveBeenCalledWith(tab)
    expect(commands.unloadTabNow).not.toHaveBeenCalled()
    expect(save).toHaveBeenCalled()
    expect(spine.pushNotification).not.toHaveBeenCalled()
  })

  it('unloads the tab in front with the view', async () => {
    spine.state.activeTabId = 't1'
    await onSessionClose('s1')
    expect(commands.unloadTabNow).toHaveBeenCalledWith(tab)
  })

  it('leaves the status alone when there is none for finished work', async () => {
    spine.settings.workStatuses = undefined
    await onSessionClose('s1')
    expect(commands.setTabWorkStatus).not.toHaveBeenCalled()
    expect(commands.unloadTab).toHaveBeenCalledWith(tab)
  })

  it('only marks the tab when main keeps it, and says so', async () => {
    decide.mockResolvedValue('keep')
    await onSessionClose('s1')
    expect(commands.setTabWorkStatus).toHaveBeenCalledWith('t1', 'fin')
    expect(commands.unloadTab).not.toHaveBeenCalled()
    expect(spine.pushNotification).toHaveBeenCalledWith('1', 'Claude', 'Session', expect.stringContaining('not unloaded'))
  })

  it('does nothing when main drops the request, or the pane is gone', async () => {
    decide.mockResolvedValue('drop')
    await onSessionClose('s1')
    await onSessionClose('unknown')
    expect(decide).toHaveBeenCalledTimes(1)
    expect(commands.setTabWorkStatus).not.toHaveBeenCalled()
    expect(commands.unloadTab).not.toHaveBeenCalled()
  })

  it.each([
    ['unsaved edits', () => spine.codePanes.set('c', { isDirty: () => true })],
    ['a view of a background process', () => spine.panes.set('2', { id: '2', stableId: 's2', isProcessView: true })]
  ])('tells main about %s', async (_name, change) => {
    change()
    await onSessionClose('s1')
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({ hasOpenWork: true }))
  })
})
