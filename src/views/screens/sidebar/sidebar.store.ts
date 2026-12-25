import type {
  SidebarNode,
  TabNode,
  ProjectNode,
  PaneStatus,
  PlanEntry,
  ActionMenuItem,
  TabWorkStatus,
  WorkStatus
} from '@views/types/types'
import { UITexts } from '@texts'
import { resolveWorkStatuses, findWorkStatus } from '@views/work-status/work-status'
import { savedLayoutLeafCount, savedLayoutTaskIds } from '@views/lazy-load/lazy-load'
import { sendSessionCommand } from '@views/session-command/send-session-command'
import { openProcessView, killProcess } from '@services/bgproc'
import { state, panes, poppedOut, settings, paneActions, renderContent, requestSidebar } from '@views/state/spine'
import { setSideBySide, exitSideBySide } from '@views/screens/content/content.store'
import {
  allTabs,
  panesInLayout,
  ancestorFolders,
  isContainer,
  findTab,
  collectPinnedRoots,
  isTabUnloaded,
  tabPaneIds
} from '@views/tree/tree'
import { paneStatus, isPlanOwnedByPane } from '@views/pane/pane'
import {
  selectPane,
  selectPage,
  openMarkdownFile,
  toggleTabDetails,
  openTerminalRunning,
  contextFolderId,
  runInSplit,
  dockPane
} from '@views/commands/commands'
import { showProjectPicker } from '@views/screens/pickers/project/project'
import { runUpdate } from '@views/screens/pickers/update/update'
import { showCommandPalette, showCommandHistory } from '@views/screens/pickers/command/command'
import { showSshConnections } from '@views/screens/pickers/ssh/ssh'
import {
  showClaudeDashboard,
  showClaudeAccountSwitcher,
  showClaudeSessionResume
} from '@views/screens/pickers/claude/claude'
import { showPlansModal } from '@views/screens/pickers/plans/plans'
import { showWorktreeDashboard } from '@views/screens/pickers/worktree/worktree'
import { showRunningProcessesDashboard, showRunningDevicesDashboard } from '@views/screens/pickers/processes/processes'
import { showImproveModal } from '@views/screens/improve-crafterm/improve-crafterm.store'
import { showDailyPlanModal } from '@views/screens/daily-plan/daily-plan.entry'
import { newWorktree } from '@services/worktrees'
import type { Crumb } from './sidebar.types'

// ---- Icons + labels --------------------------------------------------------
// Crisp disclosure chevron — CSS rotates it 90° when expanded.
export const CHEVRON_SVG =
  '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>'
// Folder glyph shown on group rows (file-explorer look).
export const FOLDER_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M1.6 4.4c0-.6.4-1 1-1h3.1l1.2 1.4H13.4c.6 0 1 .4 1 1V11.6c0 .6-.4 1-1 1H2.6c-.6 0-1-.4-1-1z" fill="currentColor"/></svg>'
// project icon: a stack/box, distinct from the folder
export const PROJECT_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 1.5l5.5 3.1v6.8L8 14.5 2.5 11.4V4.6z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M2.6 4.7L8 7.8l5.4-3.1M8 7.8v6.5" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>'
// plan-file glyph (document) shown on plan sub-rows under a terminal node
export const PLAN_SVG =
  '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M4 1.5h5l3 3v10H4z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M9 1.5v3h3M6 8h4M6 10.5h4" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>'
// feature/worktree folder icon: a git-branch glyph (marks a worktree feature)
export const WORKTREE_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4.5" cy="12.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5.1v5.8M11.5 5.1v1.2c0 2.2-1.8 3.4-3.9 3.9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>'

export const STATUS_LABEL: Record<PaneStatus, string> = {
  running: 'running',
  idle: 'idle',
  attention: 'needs input'
}

export const CLAUDE_STATUS_LABEL: Record<'in-progress' | 'question' | 'idle', string> = {
  'in-progress': 'working',
  question: 'ask',
  idle: 'idle'
}
export const CLAUDE_STATUS_TITLE: Record<'in-progress' | 'question' | 'idle', string> = {
  'in-progress': 'Claude is working',
  question: 'Claude is waiting on you',
  idle: 'Claude is idle'
}

// Work-status pill text and tooltips (hand-set vs. derived from the tab's ticket).
export const WORK_STATUS_LABEL: Record<TabWorkStatus, string> = {
  review: 'review',
  test: 'test',
  progress: 'in progress'
}
export const WORK_STATUS_TITLE: Record<'marked' | 'ticket', Record<TabWorkStatus, string>> = {
  marked: { review: 'Marked for code review', test: 'Marked for test', progress: 'Marked as in progress' },
  ticket: { review: 'Ticket is in code review', test: 'Ticket is in test', progress: 'Ticket is in progress' }
}

export const TAB_ICON: Record<string, string> = {
  'tab-terminal':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 4l3 3-3 3M8.5 11H13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  'tab-notebook':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.5 2.5H12v11H4.5zM4.5 2.5a1.5 1.5 0 0 0 0 11M7 5.5h3M7 8h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  'tab-database':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><ellipse cx="8" cy="4" rx="5" ry="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  'tab-docker':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 9h12v1.5a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 2 10.5z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M3.5 6h1.6v2H3.5zM6.2 6h1.6v2H6.2zM8.9 6h1.6v2H8.9zM6.2 3.4h1.6v2H6.2z" fill="currentColor"/></svg>',
  'tab-accounts':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="5.5" r="2.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3.4 13c0-2.5 2-4.2 4.6-4.2s4.6 1.7 4.6 4.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  'notif-tab-notifs':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 2.5a3.4 3.4 0 0 0-3.4 3.4V8L3.2 10h9.6L11.4 8V5.9A3.4 3.4 0 0 0 8 2.5zM6.6 12a1.5 1.5 0 0 0 2.8 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  'notif-tab-reminders':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8.5" r="5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 5.8V8.5l2 1.4M5.5 2.5L3 4.3M10.5 2.5L13 4.3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  'notif-tab-files':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 4.2c0-.6.4-1 1-1h3.1l1.2 1.4H13c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  'notif-tab-time':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4.5 2.5h7M4.5 13.5h7M5.3 2.5c0 2.8 5.4 3.2 5.4 5.5s-5.4 2.7-5.4 5.5M10.7 2.5c0 2.8-5.4 3.2-5.4 5.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  'notif-tab-pr':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="4.5" cy="4" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4.5" cy="12" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="12" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5.7v4.6M11.5 10.3V7.5a2 2 0 0 0-2-2H7.5l1.4-1.4M8.9 5.5L7.5 4.1" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  'notif-tab-bm':
    '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5 2.7h6v10.6l-3-2.3-3 2.3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>'
}

// Every tab in the two strips, with the shortcut shown in its hover tooltip.
export const TAB_META: { id: string; strip: 'left' | 'right'; label: string; shortcut?: string }[] = [
  { id: 'tab-terminal', strip: 'left', label: UITexts.Sidebar.tabs.terminal, shortcut: '⌘1' },
  { id: 'tab-notebook', strip: 'left', label: UITexts.Sidebar.tabs.notebook, shortcut: '⌘2' },
  { id: 'tab-database', strip: 'left', label: UITexts.Sidebar.tabs.database, shortcut: '⌘3' },
  { id: 'tab-docker', strip: 'left', label: UITexts.Sidebar.tabs.docker },
  { id: 'tab-accounts', strip: 'left', label: UITexts.Sidebar.tabs.accounts },
  { id: 'notif-tab-notifs', strip: 'right', label: UITexts.Sidebar.tabs.alerts },
  { id: 'notif-tab-reminders', strip: 'right', label: UITexts.Sidebar.tabs.reminders },
  { id: 'notif-tab-files', strip: 'right', label: UITexts.Sidebar.tabs.files },
  { id: 'notif-tab-time', strip: 'right', label: UITexts.Sidebar.tabs.time },
  { id: 'notif-tab-pr', strip: 'right', label: UITexts.Sidebar.tabs.pr },
  { id: 'notif-tab-bm', strip: 'right', label: UITexts.Sidebar.tabs.bookmarks }
]

// Effective tab id order for a strip: saved order (filtered to ids that still
// exist) followed by any TAB_META ids missing from it, so new tabs always show.
export function tabOrder(strip: 'left' | 'right'): string[] {
  const ids = TAB_META.filter((m) => m.strip === strip).map((m) => m.id)
  const saved = settings.tabDisplay.order[strip].filter((id) => ids.includes(id))
  return [...saved, ...ids.filter((id) => !saved.includes(id))]
}

// ---- Status / detail helpers (pure over the node + global store) -----------
export function statusOfNode(node: SidebarNode): PaneStatus {
  const tabs: TabNode[] = node.kind === 'tab' ? [node] : allTabs([node])
  let running = false
  for (const t of tabs) {
    for (const id of tabPaneIds(t)) {
      const p = panes.get(id)
      if (!p) continue
      const s = paneStatus(p)
      if (s === 'attention') return 'attention'
      if (s === 'running') running = true
    }
  }
  return running ? 'running' : 'idle'
}

export function tabDetail(node: TabNode): string {
  const parts: string[] = []
  if (settings.sidebar.details.status) parts.push(STATUS_LABEL[statusOfNode(node)])
  if (settings.sidebar.details.git) {
    const branch = panes.get(tabPaneIds(node)[0] ?? '')?.branch
    if (branch) parts.push(branch)
  }
  if (settings.sidebar.details.panes) {
    // An unloaded page's live root is a one-leaf placeholder, so count its saved layout.
    const n = node.pages.reduce(
      (sum, page) =>
        sum +
        (page.unloaded && page.dormantRoot
          ? savedLayoutLeafCount(page.dormantRoot)
          : panesInLayout(page.root).filter(Boolean).length),
      0
    )
    parts.push(n === 1 ? '1 pane' : `${n} panes`)
  }
  return parts.join(' · ')
}

// Plans owned by any pane in this tab, deduped by path.
export function plansForTab(node: TabNode): PlanEntry[] {
  const seen = new Set<string>()
  const out: PlanEntry[] = []
  for (const id of tabPaneIds(node)) {
    const pane = panes.get(id)
    if (!pane) continue
    for (const plan of pane.plans) {
      if (!isPlanOwnedByPane(plan, pane)) continue
      if (seen.has(plan.path)) continue
      seen.add(plan.path)
      out.push(plan)
    }
  }
  return out
}

// Is there anything to reveal under a terminal row (detail line, panes, plans)?
export function tabExpandable(node: TabNode): boolean {
  if (tabDetail(node)) return true
  if (settings.sidebar.details.paneList && tabPaneIds(node).length > 1) return true
  return plansForTab(node).length > 0
}

// Daily-task ids of a tab's terminals, over all pages. An unloaded page has no panes,
// so its ids come from the saved leaves of its dormant layout.
function tabTaskIds(node: TabNode): string[] {
  const ids: string[] = []
  for (const page of node.pages) {
    if (page.unloaded && page.dormantRoot) {
      ids.push(...savedLayoutTaskIds(page.dormantRoot))
      continue
    }
    for (const id of panesInLayout(page.root)) {
      const taskId = panes.get(id)?.dailyTaskId
      if (taskId) ids.push(taskId)
    }
  }
  return ids
}

// The issue key (e.g. CRF-12) for a terminal tab — from whichever pane in its
// layout is assigned to a daily task.
export function tabIssueKey(tab: TabNode): string | null {
  for (const taskId of tabTaskIds(tab)) {
    const key = paneActions.dailyTaskIssueKey(taskId)
    if (key) return key
  }
  return null
}

// Drop a redundant leading issue-key prefix from a tab title so the row shows
// the descriptive part (the key is surfaced separately as a badge). Worktree
// branches are named `<KEY>-<slug>`, so the key duplicates in the label. Falls
// back to the original title when stripping would leave it empty.
export function stripIssuePrefix(title: string, key: string): string {
  if (!title.toLowerCase().startsWith(key.toLowerCase())) return title
  const rest = title.slice(key.length).replace(/^[-_/\s]+/, '')
  return rest || title
}

// Claude session state for a tab: the most "active" status among its Claude panes.
export function claudeStatusOfTab(node: TabNode): 'in-progress' | 'question' | 'idle' | null {
  return claudeStatusOfPanes(tabPaneIds(node))
}

// The most "active" Claude status among the given panes (a tab, or one of its pages).
export function claudeStatusOfPanes(paneIds: string[]): 'in-progress' | 'question' | 'idle' | null {
  let result: 'in-progress' | 'question' | 'idle' | null = null
  for (const id of paneIds) {
    const p = panes.get(id)
    const s = p?.claudeStatus
    if (!s) continue
    if (s === 'in-progress') return 'in-progress'
    if (s === 'question') result = 'question'
    else if (!result) result = 'idle'
  }
  return result
}

// The intermediate daily-task status (review/test/wip) of any pane in the tab,
// if any — review wins over test, test over wip ('progress').
export function tabTaskBadge(node: TabNode): TabWorkStatus | null {
  let test = false
  let progress = false
  for (const taskId of tabTaskIds(node)) {
    const s = paneActions.dailyTaskStatus(taskId)
    if (s === 'review') return 'review'
    if (s === 'test') test = true
    else if (s === 'wip') progress = true
  }
  return test ? 'test' : progress ? 'progress' : null
}

// Whether any pane of the tab lives in a pop-out window (marked in the sidebar).
export function tabPoppedOut(node: TabNode): boolean {
  return tabPaneIds(node).some((id) => poppedOut.has(id))
}

// The row action of a popped-out terminal: bring its panes back into Crafterm.
export function makeDockTabClick(node: TabNode): () => void {
  return () => {
    for (const id of tabPaneIds(node)) if (poppedOut.has(id)) dockPane(id)
  }
}

// The configured work statuses, in settings order (built-in defaults when none is set).
function workStatusList(): WorkStatus[] {
  return resolveWorkStatuses(settings.workStatuses)
}

// Title of a configured work status (its id when the id is no longer configured).
export function workStatusTitle(id: string): string {
  return findWorkStatus(workStatusList(), id)?.title ?? id
}

// The ticket-derived status of a tab, only while its id is still configured.
export function ticketWorkStatus(node: TabNode): TabWorkStatus | null {
  const id = tabTaskBadge(node)
  return id && findWorkStatus(workStatusList(), id) ? id : null
}

// Effective work status of a tab: a hand-set status wins over its ticket's. A hand-set
// id that is no longer configured means "no status"; the saved value is left as it is.
export function tabWorkStatus(node: TabNode): TabWorkStatus | null {
  if (node.markedStatus !== undefined) {
    return findWorkStatus(workStatusList(), node.markedStatus) ? node.markedStatus : null
  }
  return ticketWorkStatus(node)
}

export interface PinnedStatusSplit {
  test: TabNode[]
  review: TabNode[]
  progress: TabNode[]
  rest: SidebarNode[]
}

interface Stamped<T> {
  node: T
  at: number
}

// Oldest pin first. Array.sort is stable, so equal stamps keep tree order.
function oldestFirst<T>(items: Stamped<T>[]): T[] {
  return [...items].sort((a, b) => a.at - b.at).map((s) => s.node)
}

// Split the Pinned area by work status: every tab with a status — pinned itself
// or anywhere inside a pinned container — moves to its status group; the pinned
// containers keep their remaining children (copies, the live tree is untouched).
// Every group is ordered by pin time, oldest first. A tab pulled out of a pinned
// container uses its own pin time, else the nearest pinned ancestor's. A node with
// no pin time sorts first (as 0).
export function splitPinnedByStatus(
  pinned: SidebarNode[],
  keep: (n: SidebarNode) => boolean
): PinnedStatusSplit {
  const stamped: Record<'test' | 'review' | 'progress', Stamped<TabNode>[]> = { test: [], review: [], progress: [] }
  const rest: Stamped<SidebarNode>[] = []
  const isGrouped = (s: TabWorkStatus): s is keyof typeof stamped => Object.hasOwn(stamped, s)
  const pull = (n: SidebarNode, ancestorAt: number | undefined): SidebarNode | null => {
    if (n.kind === 'tab') {
      // Only the three grouped statuses leave their place; any other status (the
      // user-defined ones) keeps the tab where it is.
      const status = tabWorkStatus(n)
      if (!status || !isGrouped(status)) return n
      stamped[status].push({ node: n, at: n.pinnedAt ?? ancestorAt ?? 0 })
      return null
    }
    if (!isContainer(n)) return n
    const at = n.pinned && n.pinnedAt !== undefined ? n.pinnedAt : ancestorAt
    const children: SidebarNode[] = []
    for (const c of n.children) {
      if (!keep(c)) {
        children.push(c)
        continue
      }
      const kept = pull(c, at)
      if (kept) children.push(kept)
    }
    return { ...n, children }
  }
  for (const n of pinned) {
    const kept = pull(n, undefined)
    if (kept) rest.push({ node: kept, at: kept.pinnedAt ?? 0 })
  }
  return {
    test: oldestFirst(stamped.test),
    review: oldestFirst(stamped.review),
    progress: oldestFirst(stamped.progress),
    rest: oldestFirst(rest)
  }
}

// Group path of a node ("Movve / Mobil") — shown in the Pinned section.
export function folderCrumb(id: string): Crumb | null {
  const trail = ancestorFolders(state.tree, id)
  if (!trail || trail.length === 0) return null
  return {
    text: trail.map((f) => f.name).join(' / '),
    color: [...trail].reverse().find((f) => f.color)?.color ?? null
  }
}

// Union of registered groups (settings.groups) and any group already in use.
export function knownGroups(): string[] {
  const set = new Set<string>(settings.groups)
  const walk = (n: SidebarNode): void => {
    if ((n.kind === 'project' || n.kind === 'folder') && n.group) set.add(n.group)
    if (n.kind !== 'tab') n.children.forEach(walk)
  }
  state.tree.forEach(walk)
  return [...set].sort((a, b) => a.localeCompare(b))
}

// ---- Sectioning helpers ----------------------------------------------------
// Recursively drop pinned nodes (they render in the Pinned section instead).
export function stripPinned(nodes: SidebarNode[]): SidebarNode[] {
  const out: SidebarNode[] = []
  for (const n of nodes) {
    if (n.pinned) continue
    if (isContainer(n)) out.push({ ...n, children: stripPinned(n.children) })
    else out.push(n)
  }
  return out
}

// Walk a node's subtree, returning the most recent pane activity timestamp.
export function maxActivityOf(node: SidebarNode): number {
  if (node.kind === 'tab') {
    let best = 0
    for (const id of tabPaneIds(node)) {
      const p = panes.get(id)
      if (p && p.lastActivity > best) best = p.lastActivity
    }
    return best
  }
  let best = 0
  for (const c of node.children) {
    const t = maxActivityOf(c)
    if (t > best) best = t
  }
  return best
}

// Bucket name for an activity timestamp (today / yesterday / earlier).
export function recencyBucket(ts: number): 'today' | 'yesterday' | 'earlier' {
  if (!ts) return 'earlier'
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 86_400_000
  if (ts >= startOfToday) return 'today'
  if (ts >= startOfYesterday) return 'yesterday'
  return 'earlier'
}

// ---- Archived-view predicates ----------------------------------------------
export function isArchivedTab(n: SidebarNode): boolean {
  return n.kind === 'tab' && n.status === 'archived'
}
// A node that is itself archived: a closed session (tab) or a removed worktree.
export function isArchivedNode(n: SidebarNode): boolean {
  return (n.kind === 'tab' || n.kind === 'worktree') && n.status === 'archived'
}
export function hasArchivedDescendant(n: SidebarNode): boolean {
  if (isArchivedNode(n)) return true
  if (n.kind === 'folder' || n.kind === 'project' || n.kind === 'worktree')
    return n.children.some(hasArchivedDescendant)
  return false
}

// ---- Built-in action registry ----------------------------------------------
// Registry of built-in actions, keyed by the id stored in settings.actionMenu.
export const BUILTIN_ACTION_RUN: Record<string, () => void> = {
  openProject: () => showProjectPicker(contextFolderId()),
  commandPalette: () => void showCommandPalette(),
  claudeSessions: () => showClaudeDashboard(),
  resumeClaude: () => void showClaudeSessionResume(),
  switchClaude: () => void showClaudeAccountSwitcher(),
  worktrees: () => void showWorktreeDashboard(),
  sshConnections: () => showSshConnections(),
  showPlans: () => void showPlansModal(),
  commandHistory: () => showCommandHistory(),
  updateZsh: () => void openTerminalRunning(settings.commands.openMyZsh, 'zsh config'),
  improve: () => void showImproveModal(),
  updateCrafterm: () => void runUpdate(),
  dailyPlan: () => showDailyPlanModal(),
  runningProcesses: () => showRunningProcessesDashboard(),
  runningDevices: () => showRunningDevicesDashboard(),
  sessionCommand: () => void sendSessionCommand()
}

export function runActionItem(item: ActionMenuItem): void {
  if (item.kind === 'builtin') {
    BUILTIN_ACTION_RUN[item.builtinId ?? '']?.()
    return
  }
  const cmd = (item.command ?? '').trim()
  if (!cmd) return
  if (item.opensAs === 'split') void runInSplit(cmd)
  else void openTerminalRunning(cmd, item.title)
}

// Label of an action-menu row. The session-command row follows its setting, so renaming
// the command in Settings -> Sidebar renames the menu item without a re-seed.
export function actionItemTitle(item: ActionMenuItem): string {
  return item.kind === 'builtin' && item.builtinId === 'sessionCommand' ? settings.sessionCommand.title : item.title
}

// ---- Slot-row handler factories (R4) ---------------------------------------
export function makeToggleDetails(node: TabNode): (e: MouseEvent) => void {
  return (e) => {
    e.stopPropagation()
    toggleTabDetails(node.id)
  }
}

export function makeProcessRowClick(stableId: string): (e: MouseEvent) => void {
  return (e) => {
    e.stopPropagation()
    void openProcessView(stableId)
  }
}

export function makeKillProcess(stableId: string): (e: MouseEvent) => void {
  return (e) => {
    e.stopPropagation()
    killProcess(stableId)
  }
}

export function makePaneRowClick(id: string): (e: MouseEvent) => void {
  return (e) => {
    e.stopPropagation()
    selectPane(id)
  }
}

// A page sub-row: show that page of the tab (loading it first when it is unloaded).
export function makePageRowClick(tabId: string, pageId: string): (e: MouseEvent) => void {
  return (e) => {
    e.stopPropagation()
    selectPage(tabId, pageId)
  }
}

export function makePlanRowClick(path: string): (e: MouseEvent) => void {
  return (e) => {
    e.stopPropagation()
    openMarkdownFile(path)
  }
}

export function makeNewWorktreeClick(proj: ProjectNode): (e: MouseEvent) => void {
  return (e) => {
    e.stopPropagation()
    void newWorktree(proj)
  }
}

// ---- Multi-select (todomraex8usk1) -----------------------------------------
// Cmd/Ctrl+click marks extra terminals in the sidebar. The set is view-only — it
// is never persisted and it does not move a terminal out of its tab; the content
// area just tiles the marked ones side by side until another terminal is picked.
const multiSelected = new Set<string>()

export function isMultiSelected(id: string): boolean {
  return multiSelected.has(id)
}

// The marked terminals that can still be shown — a marked one closed since
// (archived or gone) drops out, so "View N terminals" counts only real tiles.
export function multiSelectedIds(): string[] {
  return [...multiSelected].filter((id) => {
    const tab = findTab(state.tree, id)
    return !!tab && tab.status !== 'archived' && !isTabUnloaded(tab)
  })
}

// Cmd/Ctrl+click on a terminal row: add or remove it from the marked set.
export function toggleMultiSelect(id: string): void {
  if (multiSelected.has(id)) multiSelected.delete(id)
  else multiSelected.add(id)
}

export function clearMultiSelect(): void {
  multiSelected.clear()
}

// A terminal added to the tiled view from inside it: mark its row like the
// Cmd+clicked ones so the sidebar keeps showing which terminals are on screen.
export function markMultiSelected(id: string): void {
  multiSelected.add(id)
}

// Show the marked terminals tiled in the content area. A VIEW: the terminals stay
// where they are in the sidebar and in their tabs.
export function showSideBySide(tabIds: string[]): void {
  setSideBySide(tabIds)
  renderContent()
  requestSidebar()
}

// Pinned-area terminals with this work status — the rows of its section (e.g.
// "In progress"). Loaded sessions only: an archived or unloaded one has nothing to show.
export function pinnedTabsWithStatus(status: 'test' | 'review' | 'progress'): TabNode[] {
  const live = (n: SidebarNode): boolean => n.kind !== 'tab' || (n.status !== 'archived' && !isTabUnloaded(n))
  return splitPinnedByStatus(collectPinnedRoots(state.tree).filter(live), live)[status]
}

// Pin stamp of a node moved into a status group; undefined = not pinned (no pinned
// ancestor either), so it keeps its tree position.
interface PinStamped<T> {
  node: T
  at: number | undefined
}

export interface StatusSplit {
  // status id -> its tabs in section order: loaded ones first, then the unloaded ones.
  // Inside each of the two: pinned ones by pin time (oldest first), then the unpinned
  // ones in tree order
  groups: Record<string, TabNode[]>
  // the tree with the grouped tabs removed; containers are copies (the live tree is untouched)
  rest: SidebarNode[]
}

// Split the whole sidebar by work status. A tab with a status (hand-set or from its
// ticket) that passes `keep` moves out of its place into its status group, wherever it
// sits: pinned or not, inside a pinned container or not. Its pin time is its own, else
// the nearest pinned ancestor's. Nodes that fail `keep` stay where they are.
export function splitTreeByStatus(tree: SidebarNode[], keep: (n: SidebarNode) => boolean): StatusSplit {
  const stamped: Record<string, PinStamped<TabNode>[]> = {}
  const walk = (nodes: SidebarNode[], ancestorAt: number | undefined): SidebarNode[] => {
    const out: SidebarNode[] = []
    for (const n of nodes) {
      if (!keep(n)) {
        out.push(n)
        continue
      }
      if (n.kind === 'tab') {
        const status = tabWorkStatus(n)
        if (!status) {
          out.push(n)
          continue
        }
        const at = (n.pinned ? n.pinnedAt : undefined) ?? ancestorAt
        if (!stamped[status]) stamped[status] = []
        stamped[status].push({ node: n, at })
        continue
      }
      if (!isContainer(n)) {
        out.push(n)
        continue
      }
      const at = n.pinned && n.pinnedAt !== undefined ? n.pinnedAt : ancestorAt
      out.push({ ...n, children: walk(n.children, at) })
    }
    return out
  }
  const rest = walk(tree, undefined)
  const groups: Record<string, TabNode[]> = {}
  for (const id of Object.keys(stamped)) {
    const entries = stamped[id]
    const pinned = entries
      .filter((e) => e.at !== undefined)
      .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    const unpinned = entries.filter((e) => e.at === undefined)
    const ordered = [...pinned, ...unpinned].map((e) => e.node)
    groups[id] = [...ordered.filter((t) => !isTabUnloaded(t)), ...ordered.filter(isTabUnloaded)]
  }
  return { groups, rest }
}

// Every loaded tab with this work status across the whole sidebar, in section order.
// The "View N terminals" action tiles exactly this list.
export function tabsWithStatus(status: TabWorkStatus): TabNode[] {
  const live = (n: SidebarNode): boolean => n.kind !== 'tab' || (n.status !== 'archived' && !isTabUnloaded(n))
  return splitTreeByStatus(state.tree, live).groups[status] ?? []
}

// Tile a whole status section at once ("View 5 terminals in progress"). Its rows
// get marked like Cmd+clicked ones — the marks say which terminals are on screen —
// so any earlier marks give way.
export function showTabsSideBySide(tabIds: string[]): void {
  multiSelected.clear()
  for (const id of tabIds) multiSelected.add(id)
  showSideBySide(tabIds)
}

export function clearSideBySideSelection(): void {
  clearMultiSelect()
  exitSideBySide()
  renderContent()
  requestSidebar()
}
