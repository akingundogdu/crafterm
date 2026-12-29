// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SidebarNode, TabNode, FolderNode, WorkStatus } from '@views/types/types'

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
  setNodeGroup: () => {}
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

const { buildSections } = await import('@views/screens/sidebar/components/sections-builder')
const { tabWorkStatus } = await import('@views/screens/sidebar/sidebar.store')

const STATUSES: WorkStatus[] = [
  { id: 'review', title: 'Review', color: '#f2643a' },
  { id: 'now', title: 'Working on now', color: '#3b82f6' },
  { id: 'test', title: 'Testing', color: '#22c55e' }
]

interface TabOptions {
  createdAt?: number
  pinned?: boolean
  pinnedAt?: number
  marked?: string
  archived?: boolean
  unloaded?: boolean
}

const tab = (id: string, opts: TabOptions = {}): TabNode => ({
  kind: 'tab',
  id,
  title: id,
  titleLocked: false,
  color: null,
  pinned: !!opts.pinned,
  createdAt: opts.createdAt ?? 0,
  ...(opts.pinnedAt !== undefined ? { pinnedAt: opts.pinnedAt } : {}),
  pages: [
    {
      id: id + '-pg',
      title: 'Page 1',
      root: { type: 'leaf', paneId: 'p-' + id },
      ...(opts.unloaded ? { unloaded: true } : {})
    }
  ],
  activePageId: id + '-pg',
  ...(opts.marked !== undefined ? { markedStatus: opts.marked } : {}),
  ...(opts.archived ? { status: 'archived' as const } : {})
})

const folder = (id: string, children: SidebarNode[], opts: { pinned?: boolean; pinnedAt?: number } = {}): FolderNode => ({
  kind: 'folder',
  id,
  name: id,
  color: null,
  collapsed: false,
  pinned: !!opts.pinned,
  createdAt: 0,
  ...(opts.pinnedAt !== undefined ? { pinnedAt: opts.pinnedAt } : {}),
  children
})

const keepAll = (): boolean => true

// Ids of the nodes of the status section whose key is `key` (top-level rows only).
function statusIds(sections: ReturnType<typeof buildSections>, key: string): string[] | undefined {
  const section = sections.find((s) => s.key === key)
  return section?.nodes.map((n) => n.id)
}

// Every node id that appears in any section, recursing into containers' children
// (the live tree is copied, so a container's children are read from the copy).
function allIds(nodes: SidebarNode[]): string[] {
  return nodes.flatMap((n) => [n.id, ...(n.kind === 'tab' ? [] : allIds(n.children))])
}

beforeEach(() => {
  spine.panes.clear()
  spine.taskStatus.clear()
  spine.state.tree = []
  spine.settings.workStatuses = STATUSES.map((s) => ({ ...s }))
  spine.settings.sidebar.collapsedStatuses = []
})

describe('status sections', () => {
  it('orders status sections by settings, then Pinned, and gives each tab its section', () => {
    spine.state.tree = [
      folder('f', [tab('a', { marked: 'test' })]),
      tab('b', { marked: 'review' }),
      tab('c', { pinned: true, pinnedAt: 5 })
    ]
    const sections = buildSections(keepAll)
    const headers = sections.map((s) => s.header?.textContent ?? '')
    expect(headers.indexOf('Review')).toBeLessThan(headers.indexOf('Testing'))
    expect(headers.indexOf('Testing')).toBeLessThan(headers.indexOf('Pinned'))
    expect(statusIds(sections, 'review')).toEqual(['b'])
    expect(statusIds(sections, 'test')).toEqual(['a'])
    expect(statusIds(sections, 'now')).toBeUndefined()
    expect(sections.find((s) => s.header?.textContent === 'Pinned')?.nodes.map((n) => n.id)).toEqual(['c'])
  })

  it('moves an unpinned tab from anywhere into its section, by date whether pinned or not', () => {
    spine.state.tree = [
      tab('u1', { marked: 'now', createdAt: 100 }),
      folder('f', [tab('p2', { marked: 'now', createdAt: 400, pinned: true, pinnedAt: 20 })]),
      tab('p1', { marked: 'now', createdAt: 300, pinned: true, pinnedAt: 10 }),
      tab('u2', { marked: 'now', createdAt: 200 })
    ]
    expect(statusIds(buildSections(keepAll), 'now')).toEqual(['u1', 'u2', 'p1', 'p2'])
  })

  it('lists loaded tabs before unloaded ones in every status section', () => {
    spine.state.tree = [
      tab('n1', { marked: 'now', unloaded: true }),
      tab('r1', { marked: 'review', unloaded: true }),
      folder('f', [tab('n2', { marked: 'now' }), tab('r2', { marked: 'review' })]),
      tab('n3', { marked: 'now', unloaded: true }),
      tab('n4', { marked: 'now' })
    ]
    const sections = buildSections(keepAll)
    expect(statusIds(sections, 'now')).toEqual(['n2', 'n4', 'n1', 'n3'])
    expect(statusIds(sections, 'review')).toEqual(['r2', 'r1'])
  })

  it('orders the loaded and the unloaded part by date, not by pin', () => {
    spine.state.tree = [
      tab('pinned-off', { marked: 'now', createdAt: 400, pinned: true, pinnedAt: 1, unloaded: true }),
      tab('pinned-on', { marked: 'now', createdAt: 300, pinned: true, pinnedAt: 2 }),
      tab('off', { marked: 'now', createdAt: 200, unloaded: true }),
      tab('on', { marked: 'now', createdAt: 100 })
    ]
    expect(statusIds(buildSections(keepAll), 'now')).toEqual(['on', 'pinned-on', 'off', 'pinned-off'])
  })

  it('counts a tab with one running page as loaded', () => {
    const partly = tab('partly', { marked: 'now', unloaded: true })
    partly.pages.push({ id: 'partly-2', title: 'Page 2', root: { type: 'leaf', paneId: 'p-2' } })
    spine.state.tree = [tab('off', { marked: 'now', unloaded: true }), partly]
    expect(statusIds(buildSections(keepAll), 'now')).toEqual(['partly', 'off'])
  })

  it('uses the date of a tab inside a pinned container, not a pin time', () => {
    spine.state.tree = [
      folder('pf', [tab('y', { marked: 'review', createdAt: 200 })], { pinned: true, pinnedAt: 1 }),
      tab('x', { marked: 'review', createdAt: 100, pinned: true, pinnedAt: 3 })
    ]
    expect(statusIds(buildSections(keepAll), 'review')).toEqual(['x', 'y'])
  })

  it('removes grouped tabs from their old place and leaves the live tree untouched', () => {
    const live = folder('f', [tab('a', { marked: 'review' }), tab('b')])
    spine.state.tree = [live]
    const sections = buildSections(keepAll)
    expect(statusIds(sections, 'review')).toEqual(['a'])
    const remaining = allIds(sections.filter((s) => !s.collapsible).flatMap((s) => s.nodes))
    expect(remaining).toContain('b')
    expect(remaining).not.toContain('a')
    expect(live.children.map((c) => c.id)).toEqual(['a', 'b'])
  })

  it('hides a status section that has no tabs', () => {
    spine.state.tree = [tab('a', { marked: 'review' })]
    const keys = buildSections(keepAll).map((s) => s.key)
    expect(keys).toEqual(['review'])
  })

  it('does not group an archived tab', () => {
    spine.state.tree = [tab('z', { marked: 'review', archived: true })]
    const sections = buildSections((n) => n.kind !== 'tab' || n.status !== 'archived')
    expect(sections.some((s) => s.collapsible)).toBe(false)
  })

  it('treats a hand-set id that was deleted from settings as no status, leaving the tab in place', () => {
    spine.settings.workStatuses = [{ id: 'review', title: 'Review', color: '#f2643a' }]
    spine.state.tree = [tab('a', { marked: 'now' })]
    const sections = buildSections(keepAll)
    expect(sections.some((s) => s.collapsible)).toBe(false)
    expect(allIds(sections.flatMap((s) => s.nodes))).toContain('a')
  })

  it('ignores a ticket status whose id was deleted from settings', () => {
    spine.settings.workStatuses = [{ id: 'review', title: 'Review', color: '#f2643a' }]
    spine.panes.set('p-b', { dailyTaskId: 't1' })
    spine.taskStatus.set('t1', 'test')
    spine.state.tree = [tab('b')]
    const sections = buildSections(keepAll)
    expect(sections.some((s) => s.collapsible)).toBe(false)
    expect(allIds(sections.flatMap((s) => s.nodes))).toContain('b')
  })

  it('marks a section collapsed from settings: header kept, rows removed', () => {
    spine.settings.sidebar.collapsedStatuses = ['review']
    spine.state.tree = [tab('a', { marked: 'review' }), tab('b', { marked: 'test' })]
    const sections = buildSections(keepAll)
    const review = sections.find((s) => s.key === 'review')
    const test = sections.find((s) => s.key === 'test')
    expect(review?.collapsible).toBe(true)
    expect(review?.collapsed).toBe(true)
    expect(review?.nodes).toEqual([])
    expect(test?.collapsed).toBe(false)
    expect(test?.nodes.map((n) => n.id)).toEqual(['b'])
  })
})

describe('tabWorkStatus with configured statuses', () => {
  it('returns a configured hand-set id', () => {
    expect(tabWorkStatus(tab('a', { marked: 'now' }))).toBe('now')
  })

  it('returns null for a hand-set id that is no longer configured, without changing the saved value', () => {
    const node = tab('a', { marked: 'gone' })
    expect(tabWorkStatus(node)).toBeNull()
    expect(node.markedStatus).toBe('gone')
  })
})
