import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SidebarNode, TabNode } from '@views/types/types'
import type { SavedNode } from '@repositories/state.types'

const spine = vi.hoisted(() => ({
  panes: new Map<string, { dailyTaskId?: string }>(),
  taskStatus: new Map<string, string>()
}))

vi.mock('@views/screens/content/content.store', () => ({
  setSideBySide: () => {},
  exitSideBySide: () => {}
}))
vi.mock('@views/state/spine', () => ({
  state: { tree: [] },
  panes: spine.panes,
  settings: {},
  paneActions: { dailyTaskStatus: (taskId: string) => spine.taskStatus.get(taskId) ?? null },
  renderContent: () => {},
  requestSidebar: () => {}
}))
vi.mock('@services/bgproc', () => ({ openProcessView: () => {}, killProcess: () => {} }))
vi.mock('@views/pane/pane', () => ({ paneStatus: () => 'idle', isPlanOwnedByPane: () => false }))
vi.mock('@views/commands/commands', () => ({
  selectPane: () => {},
  openMarkdownFile: () => {},
  toggleTabDetails: () => {},
  openTerminalRunning: () => {},
  contextFolderId: () => null,
  runInSplit: () => {}
}))
vi.mock('@views/screens/pickers/project/project', () => ({ showProjectPicker: () => {} }))
vi.mock('@views/screens/pickers/update/update', () => ({ runUpdate: () => {} }))
vi.mock('@views/screens/pickers/command/command', () => ({
  showCommandPalette: () => {},
  showCommandHistory: () => {}
}))
vi.mock('@views/screens/pickers/ssh/ssh', () => ({ showSshConnections: () => {} }))
vi.mock('@views/screens/pickers/claude/claude', () => ({
  showClaudeDashboard: () => {},
  showClaudeAccountSwitcher: () => {},
  showClaudeSessionResume: () => {}
}))

const { tabWorkStatus, pinnedTabsWithStatus } = await import('@views/screens/sidebar/sidebar.store')
const { state } = await import('@views/state/spine')

// A tab that was loaded at startup has no panes; an unloaded one keeps its saved leaves.
const unloadedTab = (id: string, dormantRoot: SavedNode, over: Partial<TabNode> = {}): TabNode =>
  ({
    kind: 'tab',
    id,
    title: id,
    titleLocked: false,
    color: null,
    pinned: false,
    pages: [{ id: id + '-pg', title: 'Page 1', root: { type: 'leaf', paneId: '' }, unloaded: true, dormantRoot }],
    activePageId: id + '-pg',
    ...over
  }) as TabNode

const leaf = (over: Record<string, unknown>): SavedNode => ({ type: 'leaf', ...over }) as SavedNode

beforeEach(() => {
  spine.panes.clear()
  spine.taskStatus.clear()
  state.tree = []
})

describe('ticket-derived work status of an unloaded tab', () => {
  it('reads the ticket of a saved leaf (tickets[0])', () => {
    spine.taskStatus.set('t-review', 'review')
    const tab = unloadedTab('u1', leaf({ tickets: ['t-review'] }))
    expect(tabWorkStatus(tab)).toBe('review')
  })

  it('falls back to the legacy dailyTaskId of a saved leaf', () => {
    spine.taskStatus.set('t-wip', 'wip')
    const tab = unloadedTab('u2', leaf({ dailyTaskId: 't-wip' }))
    expect(tabWorkStatus(tab)).toBe('progress')
  })

  it('has no ticket status when no saved leaf carries a ticket', () => {
    const tab = unloadedTab('u3', leaf({ cwd: '/repo' }))
    expect(tabWorkStatus(tab)).toBeNull()
  })

  it('keeps a hand-set status over the ticket', () => {
    spine.taskStatus.set('t-review', 'review')
    const tab = unloadedTab('u4', leaf({ tickets: ['t-review'] }), { markedStatus: 'test' })
    expect(tabWorkStatus(tab)).toBe('test')
  })

  it('is not listed among the loaded tabs of its status section', () => {
    spine.taskStatus.set('t-review', 'review')
    spine.panes.set('p-live', { dailyTaskId: 't-review' })
    const live = {
      ...unloadedTab('live', leaf({})),
      pages: [{ id: 'live-pg', title: 'Page 1', root: { type: 'leaf', paneId: 'p-live' } }]
    } as TabNode
    const unloaded = unloadedTab('u5', leaf({ tickets: ['t-review'] }), { pinned: true, pinnedAt: 1 })
    state.tree = [live, unloaded].map((t) => ({ ...t, pinned: true, pinnedAt: 1 })) as SidebarNode[]
    expect(pinnedTabsWithStatus('review').map((t) => t.id)).toEqual(['live'])
  })
})
