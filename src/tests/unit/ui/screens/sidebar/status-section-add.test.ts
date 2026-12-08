// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import type { SidebarNode, TabNode, WorkStatus } from '@views/types/types'

const spine = vi.hoisted(() => ({
  panes: new Map<string, { dailyTaskId?: string }>(),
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
  paneActions: { dailyTaskStatus: () => null },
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
vi.mock('@views/session-command/send-session-command', () => ({ sendSessionCommand: () => {} }))

const { buildSections } = await import('@views/screens/sidebar/components/sections-builder')

const tab = (id: string, opts: { marked?: string; pinned?: boolean } = {}): TabNode => ({
  kind: 'tab',
  id,
  title: id,
  titleLocked: false,
  color: null,
  pinned: !!opts.pinned,
  ...(opts.pinned ? { pinnedAt: 1 } : {}),
  pages: [{ id: id + '-pg', title: 'Page 1', root: { type: 'leaf', paneId: 'p-' + id } }],
  activePageId: id + '-pg',
  ...(opts.marked !== undefined ? { markedStatus: opts.marked } : {})
}) as TabNode

describe('work-status section "+" flag', () => {
  it('marks every work-status section addable and leaves the other sections without it', () => {
    spine.settings.workStatuses = [{ id: 'review', title: 'Review', color: '#f2643a' }]
    spine.state.tree = [tab('a', { marked: 'review' }), tab('b', { pinned: true })]

    const sections = buildSections(() => true)
    const statusSections = sections.filter((s) => s.key !== undefined)
    const otherSections = sections.filter((s) => s.key === undefined)

    expect(statusSections).toHaveLength(1)
    expect(statusSections.every((s) => s.addable === true)).toBe(true)
    expect(otherSections.length).toBeGreaterThan(0)
    expect(otherSections.some((s) => s.addable)).toBe(false)
  })
})
