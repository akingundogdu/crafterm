import type { LayoutNode, SidebarNode, DiffPane, CodePane, TabNode, TabPage, TabWorkStatus } from '@views/types/types'
import type { SavedNode, SavedSidebarNode, SavedTabNode } from '@repositories/state.types'
import { refreshStatuslineCtx } from '@views/terminal/statusline-ctx'
import {
  state,
  panes,
  poppedOut,
  docs,
  diffPanes,
  codePanes,
  hooks,
  paneActions,
  uid,
  applyBgColor,
  applySidebarSelectedColor,
  applyDocFont,
  settings
} from '@views/state/state'
import { persistence } from '@repositories/persistence.service'
import { applyWorkStatusStyles } from '@views/work-status/work-status'
import { loadSettings, migrateLegacyState, seedActionMenu } from '@repositories/settings.service'
import { actionMenuRepo } from '@repositories'
import {
  firstPaneOf,
  findById,
  allTabs,
  savedPinnedAt,
  stampLegacyPins,
  activePage,
  applySavedEmptyPage,
  emptyLayout,
  findTab,
  panesInLayout,
  newTabPage,
  savedActivePageIndex,
  savedTabPages,
  singlePage,
  tabHasPane
} from '@views/tree/tree'
import { savedDate } from '@views/tree/date-order'
import { dateUndatedNodes, savedTabSessionIds } from '@views/tree/date-migration'
import {
  shouldLoadAtStartup,
  savedLayoutHasPopout,
  tabIsPinnedInTree
} from '@views/lazy-load/lazy-load'
import { tabWorkStatus } from '@views/screens/sidebar/sidebar.store'
import { flattenProjects } from '@views/catalog/catalog'
import {
  createPane,
  markBusy,
  refreshPaneInfo,
  applyClaudeSessionTitle,
  refreshPanePlans,
  refreshClaudeStatus,
  setPaneBackground,
  adjustActivePaneFontSize,
  resetActivePaneFontSize,
  refreshPaneDailyTask,
  createDocPane
} from '@views/pane/pane'
import { createSqlPane } from '../screens/db-pane/db-pane'
import { createCodePane } from '../screens/code-pane/code-pane'
import { setEditorOpenHandler } from '@views/editor/code-editor/code-editor'
import { applyTheme } from '../editor/monaco/monaco-setup'
import { renderContent, updatePaneHighlight } from '../screens/content/content'
import { onClaudeWaitingChanged, acknowledgeActivePane } from '@views/terminal/waiting-flash'
import { onPmTicketLinkChanged } from '@views/terminal/pm-ticket-link'
import { onSlackJobStart } from '@views/terminal/slack-job'
import { onSessionClose } from '@views/terminal/session-close'
import { loadSlackStatus, onSlackFailed, onSlackStatusChanged } from '@views/terminal/slack-link'
import { adoptBoardKey } from '../screens/daily-plan/board-key-adoption'
import { mirrorPopoutSize } from '@views/terminal/popout-geometry'
import { initNotifications, renderNotifications, toggleNotifPanel } from '../screens/notifications/notifications.shell'
import { sectionEnd, sectionStart } from '@services/profiler/profiler.counters'
import { mountStatusBar } from '@views/components/status-bar/status-bar'
import { mountPageStrip } from '@views/screens/content/components/page-strip'
import { refreshPageStrip } from '@views/screens/content/components/page-strip.store'
import { mountSidebarFooters } from '../screens/sidebar/components/sidebar-footers'
import { initAccounts } from '../screens/accounts/accounts.shell'
import { openTrackModal } from '../screens/time/components/track-modal.open'
import {
  renderSidebar,
  updateStatuses,
  updateActiveTab,
  applyOrientation,
  wireSidebarResizer,
  focusSearch,
  applySidebarFont,
  adjustSidebarFontSize,
  resetSidebarFontSize,
  sidebarHasFocus,
  applySidebarCollapsed,
  toggleSidebar,
  isNotebookMode,
  isDatabaseMode,
  setSidebarMode,
  applyTabDisplay,
  renameSelected
} from '../screens/sidebar/sidebar'
import { notebookNewNote, notebookNewFolder, notebookRenameSelected, notebookLinkFile, notebookSubTab } from '@views/notebook/notebook'
import {
  openNewDailyTask,
  showDailyPlanModal,
  assignPaneToTask,
  dailyTaskLabel,
  dailyTaskIssueKey,
  dailyTaskStatus,
  viewPaneTask,
  markPaneTaskDone,
  markPaneTaskReview,
  markPaneTaskTest
} from '../screens/daily-plan/daily-plan.shell'
import { openNewMeeting } from '../screens/meeting-notes/meeting-notes.store'
import { openReminderForm } from '../screens/reminders/components/reminder-form.open'
import { openSettings } from '../screens/settings/settings'
import {
  showProjectPicker,
  showRunAppsPicker,
  showRunApp,
  showFeaturePicker
} from '../screens/pickers/project/project'
import { showAllMarkdown } from '../screens/pickers/finders/finders'
import { showFolderPicker } from '../screens/pickers/folder/folder'
import { showCommandPalette, showTerminalSwitcher } from '../screens/pickers/command/command'
import { showStashManager, showBranchCheckout } from '../screens/pickers/git/git'
import { showGlobalSearch } from '../screens/pickers/global-search/global-search'
import { showSpotlight } from '../screens/spotlight/spotlight'
import { startWorktreeReconcile } from '@services/worktrees'
import { normalizeWorktreeScripts } from '@services/domain/worktree-command'
import { onProcessExit } from '@services/bgproc'
import { startIosWorktreePoll } from '../screens/ios-worktree/ios-worktree'
import { showImproveModal } from '../screens/improve-crafterm/improve-crafterm.store'
import { databaseNewProject } from '../screens/database/database'
import { renderDocker } from '../screens/docker/docker'
import { KEYBINDINGS, effectiveCombo, comboFromEvent, isRecording } from '@views/keybindings/keybindings'
import { terminalService, claudeService, plansService, appService, storeService, deployService, paneService, pmTicketService, sessionCloseService, slackService } from '@services'
import {
  newTab,
  newClaudeTab,
  newClaudeTabInContext,
  newFolder,
  newFolderInContext,
  showStartScreen,
  createProject,
  splitActivePane,
  splitActivePaneWithClaude,
  splitActiveWithSql,
  splitPane,
  movePaneByDrop,
  closePane,
  discardOrphanPanes,
  confirmAndClosePane,
  popOutPane,
  openPopoutWindow,
  killPoppedPane,
  rememberPopoutBounds,
  selectPane,
  cyclePane,
  openLink,
  openUrlInBrowser,
  equalizePanes,
  adjustDocFontSize,
  resetDocFontSize,
  focusPaneInDirection,
  createWorktreeFromPane,
  gitActionFromPane,
  openMarkdownInGroup,
  openCodeEditor,
  contextFolderId,
  setTabWorkStatus,
  changeTabWorkStatus,
  addEmptyPageToActiveTab,
  selectPageByOffset,
  selectPageByIndex
} from '@views/commands/commands'
import type { PopoutBounds } from '@services/pty/pty.types'

// How long the boot skeleton (index.html + app-shell/boot-skeleton.css) stays on
// screen. Counted from navigation start, not from here, so a slow module load
// eats into the wait instead of adding to it.
const BOOT_SKELETON_MS = 3000

// Swap the boot skeleton for the real shell. By the time this module is running,
// every stylesheet the entry imports has been applied, so revealing #app can no
// longer show unstyled markup. E2E (main passes ?e2e=1) reveals immediately —
// the hold is cosmetic, and every spec waits for the shell to become visible.
export function revealAppShell(): void {
  const isE2E = new URLSearchParams(location.search).has('e2e')
  const remaining = isE2E ? 0 : Math.max(0, BOOT_SKELETON_MS - performance.now())
  setTimeout(() => document.body.classList.add('app-ready'), remaining)
}

// New terminals: if the selected container (project or folder) has a command
// defined, open a terminal there and run it (project command runs in the
// project's path). Otherwise fall back to the project picker (when configured),
// else a plain blank terminal. Resolves to the created tab, or to null when the
// project picker opened instead (the picker creates its tab later).
export async function newTerminal(parentFolderId: string | null): Promise<{ tab: TabNode; paneId: string } | null> {
  const container = parentFolderId ? (findById(state.tree, parentFolderId)?.node ?? null) : null
  let cmd: string | undefined
  let path: string | undefined
  if (container?.kind === 'project') {
    cmd = container.command?.trim() || container.startup?.trim() || undefined
    path = container.path
  } else if (container?.kind === 'worktree') {
    // A worktree opens its terminals at the worktree path.
    cmd = container.startup?.trim() || undefined
    path = container.worktreePath
  } else if (container?.kind === 'folder') {
    cmd = container.startup?.trim() || undefined
    if (container.worktreePath) path = container.worktreePath
  }
  if (cmd || path) {
    // createTab pulls the container's command/startup and runs it in `path`.
    return newTab(parentFolderId, path)
  }
  const hasProjects = flattenProjects(state.tree).length > 0
  if (hasProjects && settings.askProjectOnNew) {
    showProjectPicker(parentFolderId)
    return null
  }
  return newTab(parentFolderId)
}

// The "+" on a work-status section header (showStatusAddMenu): the same terminal as Cmd+T
// (Claude: Cmd+Shift+T) in the selected group, handed the section's work status.
async function addTabWithStatus(statusId: string, claude: boolean): Promise<void> {
  const created = claude ? await newClaudeTab(contextFolderId()) : await newTerminal(contextFolderId())
  if (created) setTabWorkStatus(created.tab.id, statusId)
}

// ---- Wire render hooks + pane action dispatch ----
export function wireHooks(): void {
  // The page strip follows the active tab, its pages and their Claude state, so it
  // refreshes after each of these renders (a no-op when nothing it shows changed).
  hooks.renderSidebar = () => {
    renderSidebar()
    refreshPageStrip()
  }
  hooks.updateStatuses = () => {
    updateStatuses()
    refreshPageStrip()
  }
  hooks.updateActive = updateActiveTab
  hooks.renderContent = () => {
    renderContent()
    refreshPageStrip()
  }
  hooks.updatePaneHighlight = () => {
    updatePaneHighlight()
    acknowledgeActivePane() // switching to a waiting pane stops its flash
  }
  hooks.renderNotifications = renderNotifications
  // Let the spotlight's Shortcuts tab run any editable keybinding by id without
  // importing main.ts (avoids an import cycle).
  hooks.runShortcut = (id) => KEY_HANDLERS[id]?.()
}

export function wirePaneActions(): void {
  paneActions.select = selectPane
  paneActions.close = (id) => void confirmAndClosePane(id)
  paneActions.openLink = openLink
  paneActions.openUrl = () => void openUrlInBrowser()
  paneActions.trackTime = (id) => openTrackModal(id)
  paneActions.createWorktree = createWorktreeFromPane
  paneActions.split = (id, dir) => void splitPane(id, dir)
  paneActions.movePane = movePaneByDrop
  paneActions.popOut = popOutPane
  paneActions.git = (id, action) => void gitActionFromPane(id, action)
  paneActions.stashes = (id) => void showStashManager(id)
  paneActions.branchCheckout = (id) => void showBranchCheckout(id)
  paneActions.splitWithProject = (id) => {
    selectPane(id)
    showProjectPicker(null, { split: true })
  }
  paneActions.runApp = (project, app) => showRunApp(project, app)
  paneActions.openPlanInGroup = (originPaneId, absPath) => openMarkdownInGroup(originPaneId, absPath)
  paneActions.clarify = (paneId) => terminalService.input(paneId, '/run-clarify\r')
  paneActions.assignDailyTask = (paneId) => assignPaneToTask(paneId)
  paneActions.dailyTaskLabel = (taskId) => dailyTaskLabel(taskId)
  paneActions.dailyTaskIssueKey = (taskId) => dailyTaskIssueKey(taskId)
  paneActions.dailyTaskStatus = (taskId) => dailyTaskStatus(taskId)
  paneActions.viewTicketDetail = (paneId) => viewPaneTask(paneId)
  paneActions.markTaskDone = (paneId) => markPaneTaskDone(paneId)
  paneActions.markTaskReview = (paneId) => markPaneTaskReview(paneId)
  paneActions.markTaskTest = (paneId) => markPaneTaskTest(paneId)
  paneActions.setTabWorkStatus = (tabId, status) => setTabWorkStatus(tabId, status)
  paneActions.changeTabWorkStatus = (tabId, status) => changeTabWorkStatus(tabId, status)
  paneActions.reactivateTab = (tabId) => void loadDormantTab(tabId, { select: true })
  paneActions.loadPage = (tabId, pageId) => void loadDormantPage(tabId, pageId, { select: true })
  paneActions.addTabWithStatus = (statusId, claude) => void addTabWithStatus(statusId, claude)
}

// ---- PTY stream wiring ----
// While quitting, the main process kills every PTY; ignore those exits so we
// don't tear down the tree and overwrite the saved session with an empty one.
let quitting = false
export function wirePtyStream(): void {
  terminalService.onData((id, data) => {
    const p = panes.get(id)
    if (!p) return
    // The hottest path in the app: one call per PTY chunk, across every streaming
    // pane. Never measured until now, and xterm parses the whole chunk inline.
    const started = sectionStart()
    p.term.write(data)
    sectionEnd('term.write', started)
    // Keep a rolling ANSI-stripped tail of recent output for Claude panes only —
    // used to tell "task done" apart from "Claude is waiting on a question" when
    // the idle timer fires. Capped at a few KB to keep memory predictable.
    if (p.claude) {
      const stripped = data.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '')
      p.outputTail = (p.outputTail + stripped).slice(-4096)
    }
    markBusy(p)
  })
  appService.onAppQuitting(() => {
    quitting = true
    persistence.flush() // flush the current (still-intact) tree before any pane closes
  })
  // macOS hides the traffic lights while fullscreen — reflect that on the body so
  // the content-statusbar can drop its left clearance when not needed.
  appService.onFullscreenChange((isFull) => {
    document.body.classList.toggle('window-fullscreen', isFull)
  })
  terminalService.onExit((id) => {
    if (!quitting) closePane(id)
  })
  // A background process finished — mark it done in its worktree's process list.
  terminalService.onProcExit((id, code) => onProcessExit(id, code))
  // Clicking a native notification focuses the pane that fired it.
  paneService.onFocusPane((id) => {
    if (!panes.has(id)) return
    selectPane(id)
    // A notification click fires this while the OS is still bringing the window to
    // the front, so the terminal can lose the focus selectPane just set. Re-focus
    // once the window has settled in front.
    setTimeout(() => panes.get(id)?.term.focus(), 80)
  })
  // A pop-out window confirmed its close: kill the pane and drop its placeholder.
  terminalService.onPopoutKilled((id) => {
    // While quitting, every PTY is killed and each pop-out confirms its close;
    // closing the pane then would overwrite the flushed state and lose it.
    if (!quitting) killPoppedPane(id)
  })
  // A pop-out window resized its PTY: keep the pane's main-window xterm on the same grid.
  terminalService.onPopoutResized(mirrorPopoutSize)
  // A pop-out window moved or resized: persist its bounds for the next restart.
  terminalService.onPopoutBounds(rememberPopoutBounds)
  // Cmd+W comes from a menu accelerator so it also works while a browser pane is focused.
  terminalService.onCloseActivePane(() => {
    if (state.activePaneId) void confirmAndClosePane(state.activePaneId)
  })
}

// ---- Footer buttons ----
// The per-mode sidebar footer bars are built by mountSidebarFooters (their action
// handlers injected here); equalize-btn lives in the content area, not a footer,
// so it stays wired directly. The accounts footer's buttons are wired by the
// accounts module (initAccounts), called once the footer markup exists.
export function wireFooterButtons(): void {
  mountSidebarFooters(document.getElementById('sidebar')!, {
    onNewTerminal: () => void newTerminal(null),
    onNewClaude: () => void newClaudeTab(),
    onNewFolder: () => void newFolder(),
    onNewProject: () => void createProject(),
    onSettings: () => openSettings(),
    onNotebookNewNote: () => notebookNewNote(),
    onNotebookNewFolder: () => notebookNewFolder(),
    onNotebookLinkFile: () => notebookLinkFile(),
    onDatabaseNewProject: () => databaseNewProject(),
    onDockerRefresh: () => void renderDocker(document.getElementById('tab-list')!)
  })
  initAccounts()
  document.getElementById('equalize-btn')!.addEventListener('click', () => equalizePanes())
}

// Cmd +/- zoom: markdown doc when one is active, else sidebar (if focused),
// else the terminal font.
function activeIsDoc(): boolean {
  return !!state.activePaneId && docs.has(state.activePaneId)
}
// The start screen (agent composer) is up whenever no tab is selected. It scales off
// the doc font, so Cmd +/-/0 zoom it — text AND controls (todomrkhg31kaa).
function activeIsComposer(): boolean {
  return !state.activeTabId
}
function activeDiffPane(): DiffPane | null {
  return state.activePaneId ? diffPanes.get(state.activePaneId) ?? null : null
}
function activeCodePane(): CodePane | null {
  return state.activePaneId ? codePanes.get(state.activePaneId) ?? null : null
}
function zoomFont(delta: number): void {
  const cp = activeCodePane()
  const dp = activeDiffPane()
  if (cp) cp.setFont(delta)
  else if (dp) dp.setFont(delta)
  else if (activeIsDoc() || activeIsComposer()) adjustDocFontSize(delta)
  else if (sidebarHasFocus()) adjustSidebarFontSize(delta)
  else adjustActivePaneFontSize(delta) // only the focused terminal, not all
}
function zoomFontReset(): void {
  const cp = activeCodePane()
  const dp = activeDiffPane()
  if (cp) cp.resetFont()
  else if (dp) dp.resetFont()
  else if (activeIsDoc() || activeIsComposer()) resetDocFontSize()
  else if (sidebarHasFocus()) resetSidebarFontSize()
  else resetActivePaneFontSize()
}

// Editable shortcut actions (id -> handler); combos live in keybindings.ts.
const KEY_HANDLERS: Record<string, () => void> = {
  'new-terminal': () => void newTerminal(contextFolderId()),
  'new-page': () => addEmptyPageToActiveTab(),
  'next-page': () => selectPageByOffset(1),
  'prev-page': () => selectPageByOffset(-1),
  'new-claude': () => void newClaudeTabInContext(),
  'open-project': () =>
    isNotebookMode() ? void showAllMarkdown() : showProjectPicker(contextFolderId()),
  'terminal-switcher': () => showTerminalSwitcher(),
  'folder-picker': () => void showFolderPicker(),
  'command-palette': () => void showCommandPalette(),
  'focus-search': () => focusSearch(),
  'toggle-sidebar': () => toggleSidebar(),
  'new-folder': () => void newFolderInContext(),
  'start-screen': () => showStartScreen(),
  'split-right': () => {
    // Cmd+D is context-aware: in the Database sidebar mode it opens a SQL pane
    // (the workbench split), otherwise it splits the active terminal pane.
    if (isDatabaseMode()) splitActiveWithSql()
    else void splitActivePane('row')
  },
  'split-claude': () => void splitActivePaneWithClaude(),
  'split-picker': () => showProjectPicker(null, { split: true }),
  'global-search': () => void showGlobalSearch(),
  spotlight: () => void showSpotlight(),
  'spotlight-files': () => void showSpotlight('files'),
  'spotlight-commands': () => void showSpotlight('commands'),
  'spotlight-claude': () => void showSpotlight('claude'),
  'spotlight-terminals': () => void showSpotlight('terminals'),
  'spotlight-shortcuts': () => void showSpotlight('shortcuts'),
  'spotlight-plans': () => void showSpotlight('plans'),
  'spotlight-bookmarks': () => void showSpotlight('bookmarks'),
  'spotlight-apps': () => void showSpotlight('apps'),
  'spotlight-tasks': () => void showSpotlight('tasks'),
  'spotlight-projects': () => void showSpotlight('projects'),
  'spotlight-notebooks': () => void showSpotlight('notebooks'),
  'spotlight-accounts': () => void showSpotlight('accounts'),
  'cycle-next': () => cyclePane(1),
  'cycle-prev': () => cyclePane(-1),
  equalize: () => equalizePanes(),
  settings: () => openSettings(),
  improve: () => void showImproveModal(),
  'daily-board': () => showDailyPlanModal(),
  // Context-sensitive: rename the selected item when the left sidebar holds
  // focus, otherwise (working in a terminal) open the New reminder form.
  rename: () =>
    sidebarHasFocus()
      ? isNotebookMode()
        ? notebookRenameSelected()
        : renameSelected()
      : openReminderForm(),
  'run-apps': () => showRunAppsPicker(),
  'new-feature': () => showFeaturePicker()
}

// True while any modal overlay (settings, improve, picker, dialog…) is mounted.
// Used by the global keydown handler to suppress shortcuts that would otherwise
// fire in the wrong context (e.g. Cmd+N in Improve dispatching notebook-new-note).
function isModalActive(): boolean {
  return !!document.querySelector('.modal-overlay')
}
// Reflect the modal state on <body> so CSS / debug tooling can target it.
export function installModalObserver(): void {
  const modalObserver = new MutationObserver(() => {
    document.body.dataset.scope = isModalActive() ? 'modal' : 'global'
  })
  modalObserver.observe(document.body, { childList: true, subtree: false })
  document.body.dataset.scope = 'global'
}

// ---- Shortcuts (Cmd = metaKey). Capture phase so xterm doesn't eat them. ----
export function installGlobalKeydown(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (isRecording()) return // settings is capturing a new shortcut
      if (!e.metaKey) return
      // Whenever a modal is open, surrender the global shortcut grid to it. The
      // modal mounts its own keydown listener for its scoped shortcuts (Improve
      // handles Cmd+1/2/3 + Cmd+N internally); anything else would be a global
      // shortcut firing in the wrong context.
      if (isModalActive()) return
      // Notebook-mode shortcuts: Cmd+N new note, Cmd+Shift+N new folder. The
      // active sub-tab decides what Cmd+N creates (note / daily task / meeting).
      if (isNotebookMode() && !e.altKey && e.key.toLowerCase() === 'n') {
        const sub = notebookSubTab()
        if (sub === 'daily') {
          if (!e.shiftKey) openNewDailyTask()
        } else if (sub === 'meeting') {
          if (!e.shiftKey) openNewMeeting()
        } else if (e.shiftKey) {
          notebookNewFolder()
        } else {
          notebookNewNote()
        }
        e.preventDefault()
        e.stopPropagation()
        return
      }
      let handled = true
      // fixed shortcuts (not editable): panel toggles, pane nav, font zoom, row jump
      // option+cmd+←/→ toggle the side panels; ↑/↓ still move between panes.
      if (e.altKey && e.key === 'ArrowLeft') toggleSidebar()
      else if (e.altKey && e.key === 'ArrowRight') toggleNotifPanel()
      else if (e.altKey && e.key === 'ArrowUp') focusPaneInDirection('up')
      else if (e.altKey && e.key === 'ArrowDown') focusPaneInDirection('down')
      else if (!e.altKey && (e.key === '=' || e.key === '+')) zoomFont(1)
      else if (!e.altKey && (e.key === '-' || e.key === '_')) zoomFont(-1)
      else if (!e.altKey && e.key === '0') zoomFontReset()
      else if (!e.altKey && e.key === '1') setSidebarMode('terminal')
      else if (!e.altKey && e.key === '2') setSidebarMode('notebook')
      else if (!e.altKey && e.key === '3') setSidebarMode('database')
      // option+cmd+1..9: the Nth page of the active tab.
      else if (e.altKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) selectPageByIndex(Number(e.code.slice(5)) - 1)
      else {
        // editable shortcuts (Settings → Shortcuts)
        const combo = comboFromEvent(e)
        const action = KEYBINDINGS.find((a) => effectiveCombo(a.id) === combo)
        if (action && KEY_HANDLERS[action.id]) KEY_HANDLERS[action.id]()
        else handled = false
      }
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
    true
  )
}

// ---- Periodic cwd/git refresh + Claude session-status refresh ----
export function startPolling(): void {
  window.setInterval(() => {
    panes.forEach((p) => void refreshPaneInfo(p))
  }, 4000)
  window.setInterval(() => {
    panes.forEach((p) => void refreshClaudeStatus(p))
    void refreshStatuslineCtx()
  }, 3000)
}

export function wireServiceWatchers(): void {
  // A session jsonl under this cwd changed (most importantly a /rename): re-read
  // the title for every Claude pane on that cwd so the sidebar reflects it
  // instantly, without waiting for the 4s poll.
  claudeService.onSessionsChanged((cwd) => {
    panes.forEach((p) => {
      if (p.claude && p.cwd === cwd && p.claudeSessionId && !p.titleLocked) {
        void applyClaudeSessionTitle(p)
      }
    })
  })
  // Live plan-file refresh: a file landed in <repo>/docs/plans → re-fetch every
  // pane's plan list. Cheap (one readdir per pane in main); the periodic poll is
  // the safety net while this is the responsive path.
  plansService.onChanged(() => {
    panes.forEach((p) => void refreshPanePlans(p))
  })
  // Claude started/stopped waiting on the user in a pane: flash it while unattended.
  claudeService.onWaitingChanged(onClaudeWaitingChanged)
  // A pane was linked to a PM ticket (or its link changed): show the key in its header,
  // and give it to the task whose session has just created the ticket.
  pmTicketService.onLinkChanged((paneStableId, link) => {
    onPmTicketLinkChanged(paneStableId, link)
    adoptBoardKey(paneStableId, link)
  })
  // A Claude session was connected to a Slack thread or disconnected, or its thread fails.
  slackService.onChanged(onSlackStatusChanged)
  slackService.onFailed(onSlackFailed)
  // A job from Slack wants a session of its own.
  slackService.onJobStart((start) => void onSlackJobStart(start))
  void loadSlackStatus()
  // A Claude session asked to be closed, and its turn is over.
  sessionCloseService.onClose((paneStableId) => void onSessionClose(paneStableId))
  window.addEventListener('focus', acknowledgeActivePane)
}

// ---- Rebuild live tree from saved state (re-spawns shells) ----
// `popouts` collects the panes restored as popped out: buildLayout marks them in
// poppedOut (so the first render already shows them as popped) and the caller
// opens their windows once the rebuilt tree is in place (openRestoredPopouts).
async function buildLayout(n: SavedNode, popouts: string[]): Promise<LayoutNode> {
  if (n.type === 'leaf') {
    if (n.empty) return emptyLayout()
    if (n.sqlPane) {
      const sqlId = createSqlPane({
        connId: n.sqlPane.connId,
        sql: n.sqlPane.code,
        fileName: n.sqlPane.fileName,
        themeName: n.sqlPane.themeName
      })
      return { type: 'leaf', paneId: sqlId }
    }
    if (n.codePane) {
      const codeId = createCodePane({ path: n.codePane.path, themeName: n.codePane.themeName })
      return { type: 'leaf', paneId: codeId }
    }
    if (n.docPane) {
      const docId = createDocPane(n.docPane.path, { absolute: n.docPane.absolute })
      return { type: 'leaf', paneId: docId }
    }
    // cwd-aware resume: if the saved cwd was lost (e.g. wiped by a transient lsof
    // failure before an older build's hard kill) but we still have the Claude
    // session id, recover the session's real cwd from its jsonl so the pane —
    // and `claude --resume` — open in the right project directory.
    let cwd = n.cwd
    if (!cwd && n.claude && n.claudeSessionId) {
      cwd = (await claudeService.sessionCwd(n.claudeSessionId)) ?? undefined
    }
    const id = await createPane(cwd, { stableId: n.stableId })
    const p = panes.get(id)
    if (p && n.titleLocked && n.title) {
      p.title = n.title
      p.titleLocked = true
      p.htitle.textContent = n.title
    }
    if (p && n.claude) {
      p.claude = true
      p.claudeSessionId = n.claudeSessionId ?? null
      p.lastClaudeTitle = n.lastClaudeTitle ?? null
      // `claude --resume` continues the conversation under a NEW session id, so
      // the saved id goes stale the moment the resume spawns — /rename records
      // would land in a jsonl we never read. Baseline + unlock so refreshPaneInfo
      // captures the resumed session's fresh id; the saved id stays as the
      // --resume target and as a fallback until that capture lands.
      p.claudeSpawnedAt = Date.now()
      p.claudeSessionLocked = false
      // Resume the exact session if we captured its id, else the latest in this cwd.
      const cmd = n.claudeSessionId ? `claude --resume ${n.claudeSessionId}` : 'claude --continue'
      setTimeout(() => terminalService.input(id, cmd + '\r'), 500)
    } else if (p && n.lastCommand) {
      // Raw terminal: pre-type the last command WITHOUT a trailing CR so the user
      // sees it at the prompt and decides whether to run it (never auto-execute —
      // the last command could be destructive).
      setTimeout(() => terminalService.input(id, n.lastCommand!), 600)
    }
    if (n.bgColor) setPaneBackground(id, n.bgColor)
    if (p) {
      if (n.note) p.note = n.note // restore the "Take a note" content
      if (n.projectId) p.projectId = n.projectId
      if (n.appId) p.appId = n.appId
      // running/waiting don't survive a restart (nothing is actually live yet) —
      // normalize to idle; archived/done persist as-is.
      if (n.status) p.status = n.status === 'running' || n.status === 'waiting' ? 'idle' : n.status
      if (n.role) p.role = n.role
      if (n.popout) {
        p.popoutBounds = savedPopoutBounds(n.popout.bounds)
        poppedOut.add(id)
        popouts.push(id)
      }
      // tickets[] is canonical; fall back to the legacy single dailyTaskId.
      const ticket = n.tickets?.[0] ?? n.dailyTaskId
      if (ticket) {
        p.dailyTaskId = ticket
        refreshPaneDailyTask(id)
      }
    }
    return { type: 'leaf', paneId: id }
  }
  const children: LayoutNode[] = []
  for (const c of n.children) children.push(await buildLayout(c, popouts))
  const sizes = n.sizes && n.sizes.length === children.length ? n.sizes.slice() : children.map(() => 1)
  return { type: 'split', dir: n.dir, sizes, children }
}

// Pages whose saved layout is being rebuilt right now. A second load of the same page
// (a double click) waits for the first one instead of spawning its terminals twice.
const loadingPageIds = new Set<string>()

// Load a dormant tab's active page. See loadDormantPage.
async function loadDormantTab(tabId: string, opts: { select: boolean }): Promise<void> {
  const found = findById(state.tree, tabId)
  if (!found || found.node.kind !== 'tab') return
  await loadDormantPage(tabId, activePage(found.node).id, opts)
}

// Load one dormant page (of an archived tab, or unloaded at startup or by "Unload
// terminal"): rebuild its saved layout (re-spawns panes + PTYs, resumes Claude) and
// clear its dormant state. The tab's other pages stay as they are; reactivating an
// archived tab leaves them unloaded. `select` also makes the tab and the page active.
// The startup pass loads without selecting, so the app still opens with nothing selected.
async function loadDormantPage(tabId: string, pageId: string, opts: { select: boolean }): Promise<void> {
  const found = findById(state.tree, tabId)
  if (!found || found.node.kind !== 'tab') return
  const tab = found.node
  const page = tab.pages.find((p) => p.id === pageId)
  const saved = page?.dormantRoot
  if (!page || !saved || (tab.status !== 'archived' && !page.unloaded) || loadingPageIds.has(page.id)) return
  loadingPageIds.add(page.id)
  const popouts: string[] = []
  let root: LayoutNode
  const wasArchived = tab.status === 'archived'
  try {
    root = await buildLayout(saved, popouts)
  } finally {
    loadingPageIds.delete(page.id)
  }
  // The tab may have been archived, unloaded or closed, or the page closed, while the
  // layout was rebuilt: then the new panes have no home and are closed again.
  const stillDormant = page.dormantRoot === saved && (tab.status === 'archived') === wasArchived
  if (!findTab(state.tree, tab.id) || !tab.pages.includes(page) || !stillDormant || (!wasArchived && !page.unloaded)) {
    discardOrphanPanes(panesInLayout(root))
    return
  }
  applySavedEmptyPage(page, saved)
  // A reactivated archived tab comes back idle with its other pages unloaded; a loaded
  // unloaded page leaves the tab without a status of its own, like any live tab (its
  // status is derived from its panes when saved).
  if (tab.status === 'archived') {
    tab.status = 'idle'
    for (const other of tab.pages) if (other !== page) other.unloaded = true
  } else {
    tab.status = undefined
  }
  page.root = root
  page.dormantRoot = undefined
  page.unloaded = false
  if (opts.select) {
    tab.activePageId = page.id
    state.activeTabId = tab.id
    state.selectedNodeId = tab.id
    state.activePaneId = firstPaneOf(root)
    renderContent()
  }
  renderSidebar()
  openRestoredPopouts(popouts)
  if (opts.select && state.activePaneId) panes.get(state.activePaneId)?.term.focus()
  persistence.save()
}

// Startup pass of lazy terminal loading: loads the active page of each tab that the
// startup rule keeps (the other pages load when opened). Runs after the tree, the
// settings and the daily plan are in place, so the work status of each tab resolves.
// Selects nothing.
async function loadStartupTabs(): Promise<void> {
  const rule = settings.lazyLoad
  if (!rule.enabled) return
  for (const tab of allTabs(state.tree)) {
    const page = activePage(tab)
    if (!page.unloaded || !page.dormantRoot) continue
    const load = shouldLoadAtStartup(
      {
        hasPopout: savedLayoutHasPopout(page.dormantRoot),
        pinned: tabIsPinnedInTree(state.tree, tab.id),
        status: tabWorkStatus(tab)
      },
      rule
    )
    if (!load) continue
    try {
      await loadDormantTab(tab.id, { select: false })
    } catch (err) {
      console.error('[crafterm] lazy load failed:', err)
    }
  }
}

// Open the pop-out windows of the panes just restored as popped out. A pane that
// did not make it into the tree (a restore that failed midway) gets none.
function openRestoredPopouts(popouts: string[]): void {
  const tabs = allTabs(state.tree)
  for (const id of popouts) {
    if (tabs.some((t) => tabHasPane(t, id))) openPopoutWindow(id)
    else poppedOut.delete(id)
  }
}

// Guard persisted pop-out bounds: anything but four finite numbers with a
// positive size drops them (the pop-out then opens at its default position).
function savedPopoutBounds(v: unknown): PopoutBounds | undefined {
  if (!v || typeof v !== 'object') return undefined
  const { x, y, width, height } = v as Record<string, unknown>
  const values = [x, y, width, height]
  if (!values.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined
  if ((width as number) <= 0 || (height as number) <= 0) return undefined
  return { x: x as number, y: y as number, width: width as number, height: height as number }
}

// Guard a persisted hand-set work status: anything but a known value drops it.
// Any saved id is kept. An id that is no longer configured is ignored when the
// status is read (tabWorkStatus), so the saved value itself is never rewritten here.
function savedMarkedStatus(v: unknown): TabWorkStatus | undefined {
  return typeof v === 'string' && v ? v : undefined
}

// Rebuild a saved tab's pages. Archived sessions restore as dormant records — no
// panes/PTYs spawned (decision: archived nodes don't open on restore); each page's
// layout is kept in its dormantRoot so the session can be reactivated on demand.
// Lazy terminal loading: a page that holds no pop-out starts unloaded with its layout
// kept as dormantRoot; the startup pass (loadStartupTabs) loads the active page of the
// tabs the rule keeps. Every other page is built live.
async function restorePages(
  n: SavedTabNode,
  archived: boolean,
  popouts: string[]
): Promise<Pick<TabNode, 'pages' | 'activePageId'>> {
  const pages: TabPage[] = []
  for (const saved of savedTabPages(n)) {
    const page = newTabPage(emptyLayout(), saved.title)
    if (archived) {
      page.dormantRoot = saved.root
    } else if (settings.lazyLoad.enabled && !savedLayoutHasPopout(saved.root)) {
      page.dormantRoot = saved.root
      page.unloaded = true
    } else {
      page.root = await buildLayout(saved.root, popouts)
      applySavedEmptyPage(page, saved.root)
    }
    pages.push(page)
  }
  return { pages, activePageId: pages[savedActivePageIndex(n, pages.length)].id }
}

// `sessionIdsByTab` collects the Claude session ids saved with each tab, by the tab's new id
// (see dateUndatedNodes).
export async function buildSidebar(
  nodes: SavedSidebarNode[],
  popouts: string[],
  sessionIdsByTab: Map<string, string[]> = new Map()
): Promise<SidebarNode[]> {
  const out: SidebarNode[] = []
  for (const n of nodes) {
    if (n.kind === 'tab') {
      // Archived sessions restore as dormant records — no panes/PTYs spawned
      // (decision: archived nodes don't open on restore). The preserved layout is
      // kept in dormantRoot so the session can be reactivated on demand.
      const archived = n.status === 'archived'
      const id = uid('t')
      sessionIdsByTab.set(id, savedTabSessionIds(n))
      out.push({
        kind: 'tab',
        id,
        title: n.title || 'zsh',
        titleLocked: !!n.titleLocked,
        color: n.color ?? null,
        pinned: !!n.pinned,
        pinnedAt: savedPinnedAt(n.pinnedAt),
        createdAt: savedDate(n.createdAt) ?? 0,
        orderAt: savedDate(n.orderAt),
        ...(await restorePages(n, archived, popouts)),
        ...(archived ? { status: 'archived' as const } : {}),
        detailsOpen: !!n.detailsOpen,
        ...(archived && n.archivedByWorktree ? { archivedByWorktree: true } : {}),
        markedStatus: savedMarkedStatus(n.markedStatus)
      })
    } else if (n.kind === 'project') {
      const children = await buildSidebar(n.children, popouts, sessionIdsByTab)
      out.push({
        kind: 'project',
        // Reuse the persisted primary key so daily-task → project links survive a
        // restart; old state without an id gets a fresh one (persisted next save).
        id: n.id ?? uid('p'),
        name: n.name || 'Project',
        color: n.color ?? null,
        collapsed: !!n.collapsed,
        pinned: !!n.pinned,
        pinnedAt: savedPinnedAt(n.pinnedAt),
        createdAt: savedDate(n.createdAt) ?? 0,
        orderAt: savedDate(n.orderAt),
        children,
        path: n.path,
        command: n.command,
        group: n.group,
        startup: n.startup,
        env: n.env,
        shell: n.shell,
        apps: n.apps ? n.apps.map((a) => ({ ...a })) : undefined,
        features: n.features ? n.features.map((f) => ({ ...f })) : undefined,
        runCommands: n.runCommands ? n.runCommands.map((c) => ({ ...c })) : undefined,
        iosApp: n.iosApp,
        iosConfig: n.iosConfig
          ? {
              project: n.iosConfig.project ?? '',
              scheme: n.iosConfig.scheme ?? '',
              baseBundleId: n.iosConfig.baseBundleId ?? '',
              displayPrefix: n.iosConfig.displayPrefix ?? '',
              defaultSimulator: n.iosConfig.defaultSimulator ?? '',
              copyFiles: [...(n.iosConfig.copyFiles ?? [])],
              worktreesDir: n.iosConfig.worktreesDir ?? ''
            }
          : undefined,
        supportWorktree: n.supportWorktree,
        worktreeScripts: n.worktreeScripts ? normalizeWorktreeScripts(n.worktreeScripts) : undefined,
        issueKeyPrefix: n.issueKeyPrefix
      })
    } else if (n.kind === 'worktree' || (n.kind === 'folder' && n.worktreePath)) {
      // First-class worktree node — or migrate an old folder-with-worktreePath.
      const children = await buildSidebar(n.children, popouts, sessionIdsByTab)
      const branch = n.kind === 'worktree' ? n.branch : n.feature || n.name || ''
      out.push({
        kind: 'worktree',
        id: uid('w'),
        name: n.name || branch || 'worktree',
        color: n.color ?? null,
        collapsed: !!n.collapsed,
        pinned: !!n.pinned,
        pinnedAt: savedPinnedAt(n.pinnedAt),
        createdAt: savedDate(n.createdAt) ?? 0,
        orderAt: savedDate(n.orderAt),
        children,
        group: n.group,
        branch,
        worktreePath: n.worktreePath ?? '',
        slackProjectId: typeof n.slackProjectId === 'string' ? n.slackProjectId : undefined,
        status: n.kind === 'worktree' ? n.status ?? 'idle' : 'idle',
        processes: n.kind === 'worktree' ? n.processes?.map((p) => ({ ...p })) : undefined,
        lastRun: n.kind === 'worktree' ? n.lastRun : undefined,
        startup: n.startup,
        env: n.env,
        shell: n.shell
      })
    } else {
      const children = await buildSidebar(n.children, popouts, sessionIdsByTab)
      out.push({
        kind: 'folder',
        id: uid('f'),
        name: n.name || 'Folder',
        color: n.color ?? null,
        collapsed: !!n.collapsed,
        pinned: !!n.pinned,
        pinnedAt: savedPinnedAt(n.pinnedAt),
        createdAt: savedDate(n.createdAt) ?? 0,
        orderAt: savedDate(n.orderAt),
        children,
        group: n.group,
        feature: n.feature,
        worktreeContainer: n.worktreeContainer,
        worktreePath: n.worktreePath,
        slackProjectId: typeof n.slackProjectId === 'string' ? n.slackProjectId : undefined,
        startup: n.startup,
        env: n.env,
        shell: n.shell
      })
    }
  }
  return out
}

export async function init(): Promise<void> {
  // If we just relaunched after a self-update, cover the restore with an overlay.
  const wasUpdating = await deployService.wasUpdating()
  const updateOverlay = document.getElementById('update-overlay')
  if (wasUpdating && updateOverlay) updateOverlay.hidden = false

  const saved = await storeService.load()
  if (saved) loadSettings(saved)
  applyWorkStatusStyles(settings.workStatuses)
  if (!actionMenuRepo.getAll().length) settings.actionMenu = seedActionMenu()

  applyBgColor()
  applySidebarSelectedColor()
  applyDocFont()
  void applyTheme(settings.editorTheme) // global Monaco editor theme
  // Route editor go-to-definition (cross-file imports) into our pane system.
  setEditorOpenHandler((p, line) => openCodeEditor(p, { line }))
  applyOrientation()
  applySidebarFont()
  applySidebarCollapsed()
  // Build the top status bar into the content column before notifications init
  // (which pushes the initial unread count to the badge the status bar owns).
  mountStatusBar(document.getElementById('content-col')!, {
    onToggleSidebar: toggleSidebar,
    onToggleNotif: toggleNotifPanel
  })
  mountPageStrip(document.getElementById('content-col')!, document.getElementById('content')!)
  initNotifications()
  applyTabDisplay()
  wireSidebarResizer(() => persistence.save())

  // Restore the saved session tree. Guard it so a single failure can't leave the
  // app blank — we still fall back to whatever rebuilt, or a fresh terminal.
  const popouts: string[] = []
  const sessionIdsByTab = new Map<string, string[]>()
  try {
    if (saved?.tree?.length) {
      state.tree = stampLegacyPins(await buildSidebar(saved.tree, popouts, sessionIdsByTab))
    } else if (saved?.tabs?.length) {
      // migrate legacy flat tab list
      for (const t of saved.tabs) {
        const root = await buildLayout(t.root, popouts)
        state.tree.push({
          kind: 'tab',
          id: uid('t'),
          title: t.title || 'zsh',
          titleLocked: !!t.titleLocked,
          color: null,
          pinned: false,
          createdAt: 0,
          ...singlePage(root)
        })
      }
    }
  } catch (err) {
    console.error('[crafterm] session restore failed:', err)
  }

  // Fold any legacy catalog/features fields from old state files into state.tree.
  // Must run AFTER the sidebar is rebuilt so existing ProjectNodes are picked up
  // by path-based dedup.
  if (saved) migrateLegacyState(saved)
  // Before loadStartupTabs: that pass renders the sidebar and saves.
  await dateUndatedNodes(state.tree, sessionIdsByTab, claudeService.sessionDates)
  await loadStartupTabs()

  // Start with nothing selected: the restored terminals stay in the sidebar and the
  // content area shows its empty state (New Terminal / New Worktree / Open Project)
  // until the user picks one — no arbitrary first tab, no auto-spawned terminal
  // (todomrjaau5qa4).
  state.activeTabId = null
  state.activePaneId = null
  renderSidebar()
  renderContent()
  openRestoredPopouts(popouts)
  persistence.save()

  // Worktree manager: materialize git worktrees into sidebar nodes (generic) and
  // start the iOS build-status poll.
  startWorktreeReconcile()
  startIosWorktreePoll()

  // Update finished: flip the overlay to a brief confirmation, then dismiss.
  if (wasUpdating && updateOverlay) {
    const sub = updateOverlay.querySelector<HTMLElement>('.update-overlay-sub')
    const text = updateOverlay.querySelector<HTMLElement>('.update-overlay-text')
    updateOverlay.querySelector<HTMLElement>('.update-spinner')?.remove()
    if (text) text.textContent = 'Updated ✓'
    if (sub) sub.textContent = 'Sessions restored'
    setTimeout(() => {
      updateOverlay.classList.add('fade-out')
      setTimeout(() => (updateOverlay.hidden = true), 400)
    }, 900)
  }
}
