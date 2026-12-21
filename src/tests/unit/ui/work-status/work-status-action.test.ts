import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { TabNode, WorkStatus } from '@views/types/types'
import { emptyLayout } from '@views/tree/tree'

const h = vi.hoisted(() => ({
  state: { tree: [] as unknown[], activeTabId: null as string | null, activePaneId: null as string | null, selectedNodeId: null as string | null },
  settings: { workStatuses: [] as WorkStatus[] },
  panes: new Map<string, unknown>(),
  poppedOut: new Set<string>(),
  reactivateTab: vi.fn(),
  requestSidebar: vi.fn(),
  renderContent: vi.fn(),
  save: vi.fn(),
  serializeLayout: vi.fn((): unknown => ({ type: 'leaf', paneId: 'saved' })),
  destroyPane: vi.fn(),
  kill: vi.fn(),
  popoutDock: vi.fn(),
  promptConfirm: vi.fn(async (): Promise<boolean> => true)
}))

vi.mock('@views/state/state', () => ({
  state: h.state,
  settings: h.settings,
  panes: h.panes,
  poppedOut: h.poppedOut,
  paneActions: { reactivateTab: (id: string) => h.reactivateTab(id) },
  requestSidebar: () => h.requestSidebar(),
  renderContent: () => h.renderContent(),
  updateActive: () => {},
  updatePaneActive: () => {},
  applyDocFont: () => {},
  pushNotification: () => {},
  requestStatuses: () => {},
  uid: (p: string) => p + '-1'
}))
vi.mock('@repositories/persistence.service', () => ({
  persistence: { save: () => h.save(), serializeLayout: (l: unknown) => h.serializeLayout(l) }
}))
vi.mock('@repositories', () => ({ dailyTaskRepo: {} }))
vi.mock('@services', () => ({
  terminalService: { kill: (id: string) => h.kill(id), popoutDock: (id: string) => h.popoutDock(id) },
  fsService: {},
  paneService: {},
  gitService: {},
  shellService: {},
  appService: {},
  soundService: {}
}))
vi.mock('@views/pane/pane', () => ({ destroyPane: (id: string) => h.destroyPane(id) }))
vi.mock('@views/components/dialog/confirm', () => ({ promptConfirm: (o: unknown) => h.promptConfirm(o) }))
vi.mock('@views/components/dialog/prompt-text', () => ({ promptText: async () => null }))
vi.mock('@views/components/dialog/prompt-form', () => ({ promptForm: async () => null }))
vi.mock('@views/components/dialog/prompt-close-actions', () => ({ promptCloseActions: async () => null }))
vi.mock('@views/screens/content/content.store', () => ({
  exitSideBySide: () => {},
  isTabTiled: () => false,
  isSideBySide: () => false,
  moveSideBySidePane: () => {}
}))
vi.mock('@views/screens/ios-worktree/ios-worktree', () => ({ iosWorktreeEnvFor: () => ({}) }))
vi.mock('@views/screens/db-pane/db-pane', () => ({ createSqlPane: () => {}, destroySqlPane: () => {} }))
vi.mock('@views/screens/diff-pane/diff-pane', () => ({ createDiffPane: () => {}, destroyDiffPane: () => {} }))
vi.mock('@views/screens/file-pane/file-pane', () => ({ createFilePane: () => {}, destroyFilePane: () => {} }))
vi.mock('@views/screens/code-pane/code-pane', () => ({ createCodePane: () => {}, destroyCodePane: () => {} }))
vi.mock('@views/components/worktree-progress/worktree-progress', () => ({ showWorktreeProgress: () => ({}) }))
vi.mock('@views/components/worktree-progress/worktree-progress.store', () => ({ CREATE_STEPS: [] }))
vi.mock('@views/commands/toast', () => ({ createToastEl: () => ({}) }))
vi.mock('@views/terminal/popout-geometry', () => ({ refitDockedPane: () => {} }))
vi.mock('@views/terminal/statusline-ctx', () => ({ forgetStatuslineCtx: () => {} }))
vi.mock('@views/catalog/catalog', () => ({ findProjectByPath: () => null }))
vi.mock('@services/worktrees', () => ({}))
vi.mock('@services/domain/worktree-path', () => ({ norm: (p: string) => p }))
vi.mock('@services/domain/worktree-command', () => ({}))
vi.mock('@views/commands/link-target', () => ({ linkTargetKind: () => 'none' }))
vi.mock('@views/lib/claude-launch', () => ({ claudeLaunchFlags: () => [] }))

const { changeTabWorkStatus, runWorkStatusAction, confirmAndUnloadTab, setTabWorkStatus } = await import(
  '@views/commands/commands'
)

const STATUSES: WorkStatus[] = [
  { id: 'progress', title: 'In progress', color: '#f59e0b' },
  { id: 'done', title: 'Done', color: '#22c55e', action: 'unload' },
  { id: 'closed', title: 'Closed', color: '#888888', action: 'close' },
  { id: 'review', title: 'Review', color: '#f2643a', action: 'load' },
  { id: 'plain', title: 'Plain', color: '#111111' }
]

// A tab with one page. A loaded page holds a live leaf pane; an unloaded page keeps its
// layout in dormantRoot and an empty live root.
function makeTab(id: string, o: { status?: string; markedStatus?: string; unloaded?: boolean } = {}): TabNode {
  const unloaded = o.unloaded ?? false
  const page = {
    id: 'pg1',
    title: 'Page 1',
    root: unloaded ? emptyLayout() : { type: 'leaf', paneId: id + '-pane' },
    unloaded,
    dormantRoot: unloaded ? { type: 'leaf', paneId: 'saved' } : undefined
  }
  return {
    kind: 'tab',
    id,
    title: id,
    titleLocked: false,
    color: null,
    pinned: false,
    pages: [page],
    activePageId: 'pg1',
    status: o.status,
    markedStatus: o.markedStatus
  } as unknown as TabNode
}

function setup(tabs: TabNode[]): void {
  h.settings.workStatuses = STATUSES.map((s) => ({ ...s }))
  h.state.tree = tabs
  h.state.activeTabId = tabs[0]?.id ?? null
  h.state.activePaneId = null
}

const tabAt = (t: TabNode) => t.pages[0]

beforeEach(() => {
  vi.clearAllMocks()
})

describe('changeTabWorkStatus — action on the Change status pick', () => {
  it('unload: unloads a loaded terminal without a prompt and sets the status', () => {
    const t = makeTab('t1', { markedStatus: 'progress' })
    setup([t])
    changeTabWorkStatus('t1', 'done')
    expect(tabAt(t).unloaded).toBe(true)
    expect(t.markedStatus).toBe('done')
    expect(h.promptConfirm).not.toHaveBeenCalled()
    expect(h.destroyPane).toHaveBeenCalledWith('t1-pane')
    expect(h.save).toHaveBeenCalled()
  })

  it('close: archives the tab', () => {
    const t = makeTab('t1', { markedStatus: 'progress' })
    setup([t])
    changeTabWorkStatus('t1', 'closed')
    expect(t.status).toBe('archived')
    expect(t.markedStatus).toBe('closed')
  })

  it('close: leaves an already archived tab untouched (no second archive)', () => {
    const t = makeTab('t1', { status: 'archived', markedStatus: 'progress', unloaded: false })
    setup([t])
    changeTabWorkStatus('t1', 'closed')
    expect(h.serializeLayout).not.toHaveBeenCalled()
    expect(t.status).toBe('archived')
  })

  it('load: reactivates an unloaded terminal', () => {
    const t = makeTab('t1', { markedStatus: 'progress', unloaded: true })
    setup([t])
    changeTabWorkStatus('t1', 'review')
    expect(h.reactivateTab).toHaveBeenCalledWith('t1')
  })

  it('load: does nothing for a terminal that is already loaded', () => {
    const t = makeTab('t1', { markedStatus: 'progress' })
    setup([t])
    changeTabWorkStatus('t1', 'review')
    expect(h.reactivateTab).not.toHaveBeenCalled()
  })

  it('load: does nothing for an archived tab', () => {
    const t = makeTab('t1', { status: 'archived', markedStatus: 'progress', unloaded: true })
    setup([t])
    changeTabWorkStatus('t1', 'review')
    expect(h.reactivateTab).not.toHaveBeenCalled()
  })

  it('Clear status runs nothing and removes the status', () => {
    const t = makeTab('t1', { markedStatus: 'done' })
    setup([t])
    changeTabWorkStatus('t1', null)
    expect(t.markedStatus).toBeUndefined()
    expect(tabAt(t).unloaded).toBe(false)
    expect(h.destroyPane).not.toHaveBeenCalled()
  })

  it('re-picking the current status runs nothing', () => {
    const t = makeTab('t1', { markedStatus: 'done' })
    setup([t])
    changeTabWorkStatus('t1', 'done')
    expect(tabAt(t).unloaded).toBe(false)
    expect(h.destroyPane).not.toHaveBeenCalled()
  })

  it('a status with no action only sets the status and logs nothing', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const t = makeTab('t1', { markedStatus: 'progress' })
    setup([t])
    changeTabWorkStatus('t1', 'plain')
    expect(t.markedStatus).toBe('plain')
    expect(tabAt(t).unloaded).toBe(false)
    expect(info).not.toHaveBeenCalled()
    info.mockRestore()
  })

  it('logs one line with the tab, status and action when an action runs', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const t = makeTab('t1', { markedStatus: 'progress' })
    setup([t])
    changeTabWorkStatus('t1', 'done')
    expect(info).toHaveBeenCalledWith('[work-status] action', { tabId: 't1', status: 'done', action: 'unload' })
    info.mockRestore()
  })
})

describe('setTabWorkStatus — never runs an action', () => {
  it('sets the status on a loaded tab and leaves it loaded', () => {
    const t = makeTab('t1', { markedStatus: 'progress' })
    setup([t])
    setTabWorkStatus('t1', 'done')
    expect(t.markedStatus).toBe('done')
    expect(tabAt(t).unloaded).toBe(false)
    expect(h.destroyPane).not.toHaveBeenCalled()
  })
})

describe('runWorkStatusAction', () => {
  it('unload on an already unloaded tab does nothing', () => {
    const t = makeTab('t1', { unloaded: true })
    setup([t])
    runWorkStatusAction('t1', 'unload')
    expect(h.destroyPane).not.toHaveBeenCalled()
    expect(tabAt(t).unloaded).toBe(true)
  })
})

describe('confirmAndUnloadTab — manual unload still asks first', () => {
  it('unloads only after the user confirms', async () => {
    const t = makeTab('t1')
    setup([t])
    h.promptConfirm.mockResolvedValueOnce(false)
    await confirmAndUnloadTab('t1')
    expect(tabAt(t).unloaded).toBe(false)
    expect(h.promptConfirm).toHaveBeenCalledTimes(1)

    h.promptConfirm.mockResolvedValueOnce(true)
    await confirmAndUnloadTab('t1')
    expect(tabAt(t).unloaded).toBe(true)
  })
})
