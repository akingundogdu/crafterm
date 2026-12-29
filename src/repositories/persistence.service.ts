import type { LayoutNode, NodeStatus, SidebarNode, AppNotification, TabNode, TabPage } from '@views/types/types'
import type { SavedState, SavedSidebarNode, SavedNode, SavedTabNode } from '@repositories/state.types'
import { defaultPageTitle, isEmptyPage, isTabUnloaded, savedEmptyPage, tabPaneIds } from '@views/tree/tree'
import { sectionEnd, sectionStart } from '@services/profiler/profiler.counters'
import {
  panes,
  docs,
  sqlPanes,
  codePanes,
  poppedOut,
  state,
  settings,
  notifications,
  commandHistory,
  NOTIF_PERSIST_WINDOW_MS,
  NOTIF_PERSIST_CAP
} from '@views/state/state'
import { bookmarks } from '@models/bookmark'
import { accounts } from '@models/account'
import { reminders } from '@models/reminder'
import { timeEntries } from '@models/time-entry'
import { meetingNotes } from '@models/meeting-note'
import { dailyPlan } from '@models/daily-plan'
import { pmTicketAttempts } from '@models/pm-ticket-attempt'
import { dbTree } from '@models/db-tree'
import { storeService } from '@services'

// Renderer persistence/data layer. Owns the debounced save, the serialize
// pipeline (live singletons -> SavedState), and the save-status chip feed.
// `state.ts` keeps only the live singletons; nothing here is imported by it at
// module-init time, so there is no cycle.

let saveTimer: number | null = null

const saveStatus = {
  pending: false,
  lastSavedAt: 0
}
const saveStatusListeners = new Set<() => void>()
function emitSaveStatus(): void {
  saveStatusListeners.forEach((cb) => cb())
}

export function serializeLayout(node: LayoutNode): SavedNode {
  if (node.type === 'leaf') {
    const sp = sqlPanes.get(node.paneId)
    if (sp) {
      return {
        type: 'leaf',
        sqlPane: {
          connId: sp.connId,
          code: sp.getCode(),
          fileName: sp.fileName,
          themeName: sp.themeName
        }
      }
    }
    const cp = codePanes.get(node.paneId)
    if (cp) {
      return { type: 'leaf', codePane: { path: cp.path, themeName: cp.themeName } }
    }
    const dp = docs.get(node.paneId)
    if (dp) {
      return { type: 'leaf', docPane: { path: dp.relPath, absolute: dp.absolute } }
    }
    const p = panes.get(node.paneId)
    const leaf: SavedNode = { type: 'leaf' }
    if (p?.stableId) leaf.stableId = p.stableId // keep plan-file ownership across restarts
    if (p?.titleLocked) {
      leaf.title = p.title
      leaf.titleLocked = true
    }
    if (p?.cwd) leaf.cwd = p.cwd // restore in the same directory
    // Pre-type the last command on restore for raw terminals. Skipped for Claude
    // panes — they resume via `claude --resume`, not by re-typing the command.
    if (p?.lastCommand && !p.claude) leaf.lastCommand = p.lastCommand
    if (p?.note) leaf.note = p.note // per-pane "Take a note" content
    if (p?.claude) leaf.claude = true // resume the Claude session on restore
    if (p?.claudeSessionId) leaf.claudeSessionId = p.claudeSessionId // exact session for --resume
    // Last /rename seen — so a restart can't mistake the stored title for a new
    // rename and let it clobber a locked (ticket/manual) title.
    if (p?.lastClaudeTitle) leaf.lastClaudeTitle = p.lastClaudeTitle
    if (p?.bgColor) leaf.bgColor = p.bgColor // per-pane background
    if (p?.projectId) leaf.projectId = p.projectId
    if (p?.appId) leaf.appId = p.appId
    if (p?.status) leaf.status = p.status
    if (p?.role) leaf.role = p.role
    // Persisted as the multi-valued tickets[]; the single in-memory dailyTaskId
    // is the current source until the multi-ticket UI (todo14).
    if (p?.dailyTaskId) leaf.tickets = [p.dailyTaskId]
    if (poppedOut.has(node.paneId)) leaf.popout = p?.popoutBounds ? { bounds: p.popoutBounds } : {}
    return leaf
  }
  return {
    type: 'split',
    dir: node.dir,
    sizes: node.sizes.slice(),
    children: node.children.map(serializeLayout)
  }
}

// Strip notifications down to the most recent, in-window entries so a restart
// restores the panel without bloating the on-disk JSON.
function serializeNotifications(): AppNotification[] {
  const cutoff = Date.now() - NOTIF_PERSIST_WINDOW_MS
  return notifications.filter((n) => n.time >= cutoff).slice(0, NOTIF_PERSIST_CAP)
}

// A tab's status is derived from its panes: waiting > running > (all archived →
// archived) > idle. Mirrors the unified data model (a container reflects its
// children's lifecycle).
function deriveTabStatus(paneIds: string[]): NodeStatus {
  const statuses = paneIds
    .map((id) => panes.get(id)?.status)
    .filter((s): s is NodeStatus => !!s)
  if (!statuses.length) return 'idle'
  if (statuses.includes('waiting')) return 'waiting'
  if (statuses.includes('running')) return 'running'
  if (statuses.every((s) => s === 'archived')) return 'archived'
  return 'idle'
}

// Archived and unloaded pages keep their preserved layout (dormantRoot) so they stay
// loadable; the live root is just an empty placeholder while dormant.
// An empty page is saved as a marked leaf so restore does not spawn a terminal there.
function serializePageRoot(tab: TabNode, page: TabPage): SavedNode {
  if (page.dormantRoot && (tab.status === 'archived' || page.unloaded)) return page.dormantRoot
  if (isEmptyPage(page)) return savedEmptyPage(page)
  return serializeLayout(page.root)
}

// `root` always holds the first page, so a single-page tab is saved exactly as
// before pages existed. `pages` is added only when there is more to keep.
function serializePages(tab: TabNode): Pick<SavedTabNode, 'root' | 'pages' | 'activePage'> {
  const roots = tab.pages.map((page) => serializePageRoot(tab, page))
  const plain = tab.pages.length === 1 && tab.pages[0].title === defaultPageTitle(1)
  if (plain) return { root: roots[0] }
  const active = tab.pages.findIndex((p) => p.id === tab.activePageId)
  return {
    root: roots[0],
    pages: tab.pages.map((page, i) => ({ title: page.title, root: roots[i] })),
    activePage: Math.max(0, active)
  }
}

// An undated node (createdAt 0) is saved without a date, so the next launch looks it up again.
function serializeDates(node: SidebarNode): Pick<SavedSidebarNode, 'createdAt' | 'orderAt'> {
  return {
    ...(node.createdAt > 0 ? { createdAt: node.createdAt } : {}),
    ...(node.orderAt !== undefined ? { orderAt: node.orderAt } : {})
  }
}

function serializeNode(node: SidebarNode): SavedSidebarNode {
  if (node.kind === 'tab') {
    return {
      kind: 'tab',
      title: node.title,
      titleLocked: node.titleLocked,
      color: node.color,
      pinned: node.pinned,
      ...(node.pinnedAt !== undefined ? { pinnedAt: node.pinnedAt } : {}),
      ...serializeDates(node),
      ...serializePages(node),
      status: isTabUnloaded(node) ? 'idle' : (node.status ?? deriveTabStatus(tabPaneIds(node))),
      ...(node.detailsOpen ? { detailsOpen: true } : {}),
      ...(node.archivedByWorktree ? { archivedByWorktree: true } : {}),
      ...(node.markedStatus ? { markedStatus: node.markedStatus } : {})
    }
  }
  if (node.kind === 'project') {
    return {
      kind: 'project',
      id: node.id,
      name: node.name,
      color: node.color,
      collapsed: node.collapsed,
      pinned: node.pinned,
      ...(node.pinnedAt !== undefined ? { pinnedAt: node.pinnedAt } : {}),
      ...serializeDates(node),
      children: node.children.map(serializeNode),
      path: node.path,
      ...(node.command ? { command: node.command } : {}),
      ...(node.group ? { group: node.group } : {}),
      ...(node.startup ? { startup: node.startup } : {}),
      ...(node.env ? { env: node.env } : {}),
      ...(node.shell ? { shell: node.shell } : {}),
      ...(node.apps && node.apps.length ? { apps: node.apps } : {}),
      ...(node.features && node.features.length ? { features: node.features } : {}),
      ...(node.runCommands && node.runCommands.length ? { runCommands: node.runCommands } : {}),
      ...(node.supportWorktree ? { supportWorktree: true } : {}),
      ...(node.worktreeScripts && (node.worktreeScripts.pre.length || node.worktreeScripts.post.length)
        ? { worktreeScripts: node.worktreeScripts }
        : {}),
      ...(node.iosApp ? { iosApp: true } : {}),
      ...(node.iosConfig ? { iosConfig: node.iosConfig } : {}),
      ...(node.issueKeyPrefix ? { issueKeyPrefix: node.issueKeyPrefix } : {})
    }
  }
  if (node.kind === 'worktree') {
    return {
      kind: 'worktree',
      name: node.name,
      color: node.color,
      collapsed: node.collapsed,
      pinned: node.pinned,
      ...(node.pinnedAt !== undefined ? { pinnedAt: node.pinnedAt } : {}),
      ...serializeDates(node),
      children: node.children.map(serializeNode),
      branch: node.branch,
      worktreePath: node.worktreePath,
      ...(node.slackProjectId ? { slackProjectId: node.slackProjectId } : {}),
      status: node.status ?? 'idle',
      ...(node.group ? { group: node.group } : {}),
      ...(node.lastRun ? { lastRun: node.lastRun } : {}),
      ...(node.processes && node.processes.length ? { processes: node.processes } : {}),
      ...(node.startup ? { startup: node.startup } : {}),
      ...(node.env ? { env: node.env } : {}),
      ...(node.shell ? { shell: node.shell } : {})
    }
  }
  return {
    kind: 'folder',
    name: node.name,
    color: node.color,
    collapsed: node.collapsed,
    pinned: node.pinned,
    ...(node.pinnedAt !== undefined ? { pinnedAt: node.pinnedAt } : {}),
    ...serializeDates(node),
    children: node.children.map(serializeNode),
    ...(node.group ? { group: node.group } : {}),
    ...(node.feature ? { feature: node.feature } : {}),
    ...(node.worktreeContainer ? { worktreeContainer: true } : {}),
    ...(node.worktreePath ? { worktreePath: node.worktreePath } : {}),
    ...(node.slackProjectId ? { slackProjectId: node.slackProjectId } : {}),
    ...(node.startup ? { startup: node.startup } : {}),
    ...(node.env ? { env: node.env } : {}),
    ...(node.shell ? { shell: node.shell } : {})
  }
}

// Bumped when the persisted shape changes. Main backs up the state file once
// before loading any state whose schemaVersion is below this (migrate-on-load).
const SCHEMA_VERSION = 5

// Timed for the profiler: this walks the tree into a fresh SavedState and hands
// roughly a megabyte to main, and the state file grows over a session — so the cost
// is both unmeasured and of a shape that worsens with uptime.
function persist(): void {
  const started = sectionStart()
  const data: SavedState = {
    schemaVersion: SCHEMA_VERSION,
    tree: state.tree.map(serializeNode),
    theme: settings.themeName,
    customTheme: settings.customTheme,
    font: settings.font,
    bgColor: settings.bgColor,
    sidebarSelectedColor: settings.sidebarSelectedColor,
    sidebarSelectedBg: settings.sidebarSelectedBg,
    sidebarSelectedText: settings.sidebarSelectedText,
    sidebarActiveBg: settings.sidebarActiveBg,
    sidebarActiveText: settings.sidebarActiveText,
    editorTheme: settings.editorTheme,
    docFontSize: settings.docFontSize,
    codeRoot: settings.codeRoot,
    defaultShell: settings.defaultShell,
    prProjects: settings.prProjects,
    codeExtensions: settings.codeExtensions,
    todoFile: settings.todoFile,
    repoPath: settings.repoPath,
    updateCommand: settings.updateCommand,
    commands: settings.commands,
    environments: settings.environments,
    groups: settings.groups,
    actionMenu: settings.actionMenu,
    sshConnections: settings.sshConnections,
    paletteCommands: settings.paletteCommands,
    worktreeScripts: settings.worktreeScripts,
    notifPanelSize: settings.notifPanelSize,
    notifSound: settings.notifSound,
    reminders,
    reminderDefaults: settings.reminderDefaults,
    bookmarks,
    accounts,
    claudePlanCaps: settings.claudePlanCaps,
    claudeUsageAuth: settings.claudeUsageAuth,
    claudeUsageNotify: settings.claudeUsageNotify,
    explorerRoot: settings.explorerRoot,
    explorerExclude: settings.explorerExclude,
    linkedFiles: settings.linkedFiles,
    notebookColors: settings.notebookColors,
    dbTree,
    timeEntries,
    dailyPlan,
    meetingNotes,
    pmTicketAttempts,
    askProjectOnNew: settings.askProjectOnNew,
    tabDisplay: settings.tabDisplay,
    bindings: settings.bindings,
    commandHistory,
    sidebar: settings.sidebar,
    workStatuses: settings.workStatuses.map((s) => ({ ...s })),
    lazyLoad: { enabled: settings.lazyLoad.enabled, loadAtStartup: [...settings.lazyLoad.loadAtStartup] },
    sessionCommand: { title: settings.sessionCommand.title, command: settings.sessionCommand.command },
    notifications: serializeNotifications()
  }
  storeService.save(data)
  sectionEnd('persist', started)
  saveStatus.pending = false
  saveStatus.lastSavedAt = Date.now()
  emitSaveStatus()
}

export const persistence = {
  // Debounced save (300ms). Coalesces bursts of mutations into one write.
  save(): void {
    if (saveTimer) clearTimeout(saveTimer)
    if (!saveStatus.pending) {
      saveStatus.pending = true
      emitSaveStatus()
    }
    saveTimer = window.setTimeout(persist, 300)
  },
  // Persist immediately (e.g. on app quit), cancelling any pending debounced save.
  flush(): void {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    persist()
  },
  serializeLayout,
  // Save-status feed for the "Saving… / Saved HH:MM:SS" chip in Settings.
  status: saveStatus,
  subscribe(cb: () => void): () => void {
    saveStatusListeners.add(cb)
    return () => saveStatusListeners.delete(cb)
  }
}

// App-tracked command history (commands typed in the app's terminals).
export function recordCommand(cmd: string): void {
  const c = cmd.trim()
  if (!c || c.length > 500) return
  if (commandHistory[commandHistory.length - 1] === c) return // skip immediate repeats
  commandHistory.push(c)
  if (commandHistory.length > 1000) commandHistory.splice(0, commandHistory.length - 1000)
  persistence.save()
}
