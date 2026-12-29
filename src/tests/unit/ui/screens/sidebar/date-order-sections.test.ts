// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { FolderNode, SidebarNode, TabNode, WorkStatus } from '@views/types/types'
import type { TreeRow, TreeSectionData } from '@views/components/tree/tree'

const spine = vi.hoisted(() => ({
  panes: new Map<string, { dailyTaskId?: string }>(),
  taskStatus: new Map<string, string>(),
  state: { tree: [] as SidebarNode[] },
  settings: {
    workStatuses: [] as WorkStatus[],
    sidebar: {
      collapsedStatuses: [] as string[],
      groupByRecency: false,
      details: { status: true, git: true, panes: true, paneList: false },
      newTree: true
    }
  }
}))

vi.mock('@views/screens/content/content.store', () => ({
  setSideBySide: () => {},
  exitSideBySide: () => {}
}))
vi.mock('@views/state/spine', () => ({
  state: spine.state,
  panes: spine.panes,
  poppedOut: new Set<string>(),
  settings: spine.settings,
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
  runInSplit: () => {},
  setNodeGroup: () => {},
  moveNode: () => {}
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

vi.mock('@repositories/persistence.service', () => ({ persistence: { save: () => {} } }))
vi.mock('@services/worktrees', () => ({ isWorktreeContainer: () => false, worktreeProjectOf: () => null, newWorktree: () => {} }))
vi.mock('@views/terminal/statusline-ctx', () => ({ paneCtxSuffix: () => '', tabCtxOf: () => null }))
vi.mock('@views/screens/sidebar/components/context-menu-builder', () => ({ buildMenu: () => [], showStatusAddMenu: () => {} }))
vi.mock('@views/screens/sidebar/components/slot-builders', () => ({
  buildLeading: () => null,
  buildTrailing: () => null,
  buildBelow: () => null
}))
const mounted = vi.hoisted(() => ({ sections: [] as unknown[] }))
vi.mock('@views/components/tree/tree', () => ({
  mountTree: () => ({ setSections: (sections: unknown[]) => (mounted.sections = sections), visibleIds: () => [] })
}))

const { buildSections } = await import('@views/screens/sidebar/components/sections-builder')
const { tabsWithStatus } = await import('@views/screens/sidebar/sidebar.store')
const { buildAdapter } = await import('@views/screens/sidebar/components/tree-adapter')
const { createSidebarTree } = await import('@views/screens/sidebar/components/sidebar-tree')

interface Options {
  pinned?: boolean
  pinnedAt?: number
  orderAt?: number
  marked?: string
  unloaded?: boolean
  archived?: boolean
  group?: string
}
const shared = (createdAt: number, o: Options) => ({
  color: null,
  pinned: !!o.pinned,
  createdAt,
  ...(o.pinnedAt !== undefined ? { pinnedAt: o.pinnedAt } : {}),
  ...(o.orderAt !== undefined ? { orderAt: o.orderAt } : {})
})
const tab = (id: string, createdAt: number, o: Options = {}): TabNode => ({
  kind: 'tab',
  id,
  title: id,
  titleLocked: false,
  ...shared(createdAt, o),
  pages: [
    { id: id + '-pg', title: 'Page 1', root: { type: 'leaf', paneId: 'p-' + id }, ...(o.unloaded ? { unloaded: true } : {}) }
  ],
  activePageId: id + '-pg',
  ...(o.marked ? { markedStatus: o.marked } : {}),
  ...(o.archived ? { status: 'archived' as const } : {})
})
const folder = (id: string, createdAt: number, children: SidebarNode[] = [], o: Options = {}): FolderNode => ({
  kind: 'folder',
  id,
  name: id,
  collapsed: false,
  ...shared(createdAt, o),
  children,
  ...(o.group ? { group: o.group } : {})
})

const notArchived = (n: SidebarNode): boolean => n.kind !== 'tab' || n.status !== 'archived'
const sectionsOf = (): Record<string, string[]> =>
  Object.fromEntries(buildSections(notArchived).map((s) => [s.header?.textContent ?? '', s.nodes.map((n) => n.id)]))
const adapterCtx = {
  passesArchiveFilter: notArchived,
  focusList: () => {},
  beginRename: () => {},
  isArchivedView: () => false,
  toggleArchivedView: () => {},
  renderSidebar: () => {}
}

beforeEach(() => {
  spine.state.tree = []
  spine.settings.workStatuses = [{ id: 'now', title: 'Now', color: '#3b82f6' }]
  spine.settings.sidebar.groupByRecency = false
})

describe('sidebar sections by date', () => {
  it('orders a status section loaded first, then by date, and ignores pins', () => {
    spine.state.tree = [
      tab('off-new', 60, { marked: 'now', unloaded: true, pinned: true, pinnedAt: 1 }),
      tab('on-new', 50, { marked: 'now', pinned: true, pinnedAt: 2 }),
      folder('f', 1, [tab('on-old', 20, { marked: 'now' }), tab('off-old', 10, { marked: 'now', unloaded: true })], {
        pinned: true,
        pinnedAt: 3
      }),
      tab('on-moved', 99, { marked: 'now', orderAt: 30 })
    ]
    expect(sectionsOf().Now).toEqual(['on-old', 'on-moved', 'on-new', 'off-old', 'off-new'])
    expect(tabsWithStatus('now').map((t) => t.id)).toEqual(['on-old', 'on-moved', 'on-new'])
  })

  it('orders Pinned by creation date, not by pin time or depth', () => {
    spine.state.tree = [
      tab('p3', 30, { pinned: true, pinnedAt: 1 }),
      folder('f', 5, [tab('p1', 10, { pinned: true, pinnedAt: 3 })]),
      folder('p2', 20, [], { pinned: true, pinnedAt: 2 })
    ]
    expect(sectionsOf().Pinned).toEqual(['p1', 'p2', 'p3'])
  })

  it('orders Free tabs and the containers below them', () => {
    spine.state.tree = [tab('t2', 40), folder('f2', 30), tab('t1', 20), folder('f1', 10)]
    expect(sectionsOf()).toEqual({ Free: ['t1', 't2'], '': ['f1', 'f2'] })
    expect(spine.state.tree.map((n) => n.id)).toEqual(['t2', 'f2', 't1', 'f1'])
  })

  it('orders the containers of every group', () => {
    spine.state.tree = [
      folder('w2', 40, [], { group: 'Work' }),
      folder('u2', 30),
      folder('w1', 20, [], { group: 'Work' }),
      folder('u1', 10)
    ]
    expect(buildSections(notArchived).map((s) => s.nodes.map((n) => n.id))).toEqual([['w1', 'w2'], ['u1', 'u2']])
  })

  it('orders recency buckets', () => {
    spine.settings.sidebar.groupByRecency = true
    spine.state.tree = [tab('b', 30), folder('c', 40), tab('a', 20)]
    expect(sectionsOf()).toEqual({ Earlier: ['a', 'b', 'c'] })
  })
})

describe('children of a container by date', () => {
  const parent = (): FolderNode =>
    folder('f', 1, [
      tab('new', 50),
      tab('gone', 5, { archived: true }),
      folder('sub', 30, [tab('s2', 9), tab('s1', 8)]),
      tab('old', 10)
    ])

  it('are sorted by the tree adapter, without the filtered ones', () => {
    const f = parent()
    expect(buildAdapter(adapterCtx).children(f).map((n) => n.id)).toEqual(['old', 'sub', 'new'])
    expect(f.children.map((n) => n.id)).toEqual(['new', 'gone', 'sub', 'old'])
  })

  it('are sorted in the rows of the sidebar tree, at every level', () => {
    createSidebarTree(document.createElement('div'), adapterCtx).renderSections([{ nodes: [parent()] }])
    const [section] = mounted.sections as TreeSectionData[]
    const ids = (rows: TreeRow[] = []): unknown[] => rows.map((r) => (r.isContainer ? [r.id, ids(r.children)] : r.id))
    expect(ids(section.rows)).toEqual([['f', ['old', ['sub', ['s1', 's2']], 'new']]])
  })
})
