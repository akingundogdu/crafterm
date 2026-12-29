import type {
  Dir,
  LayoutNode,
  SidebarNode,
  TabNode,
  TabPage,
  FolderNode,
  ProjectNode,
  WorktreeNode,
  Application,
  WorktreeScript,
  TabWorkStatus
} from '@views/types/types'
import { MAX_FOLDER_DEPTH } from '@views/types/types'
import { claudeLaunchFlags, type ClaudeEffort, type ClaudeModel } from '@views/lib/claude-launch'
import { linkTargetKind } from './link-target'
import { forgetStatuslineCtx } from '@views/terminal/statusline-ctx'
import {
  panes,
  browsers,
  docs,
  sqlPanes,
  diffPanes,
  filePanes,
  codePanes,
  poppedOut,
  state,
  settings,
  uid,
  requestSidebar,
  requestStatuses,
  renderContent,
  updateActive,
  updatePaneActive,
  applyDocFont,
  paneActions,
  pushNotification
} from '@views/state/state'
import { exitSideBySide, isTabTiled, isSideBySide, moveSideBySidePane } from '@views/screens/content/content.store'
import { persistence } from '@repositories/persistence.service'
import type { PopoutBounds } from '@services/pty/pty.types'
import {
  firstPaneOf,
  panesInLayout,
  layoutContains,
  splitInLayout,
  removePaneFromLayout,
  movePaneInLayout,
  findById,
  findTab,
  findTabByPane,
  findPageByClaudeSession,
  allTabs,
  isDescendant,
  depthOfFolder,
  subtreeFolderDepth,
  makeFolder,
  makeProject,
  projectOf,
  isContainer,
  togglePinOn,
  activatePageOfPane,
  activePage,
  activeRoot,
  emptyLayout,
  isEmptyPage,
  savedEmptyPage,
  newTabPage,
  nextPageTitle,
  pageFocusPane,
  pageOfPane,
  singlePage,
  tabPaneIds
} from '@views/tree/tree'
import { dropPosition, flattenNodes, nextCreatedAt } from '@views/tree/date-order'
import { findProjectByPath } from '@views/catalog/catalog'
import { resolveWorkStatuses, workStatusActionFor } from '@views/work-status/work-status'
import type { WorkStatusAction } from '@views/types/types'
import { iosWorktreeEnvFor } from '../screens/ios-worktree/ios-worktree'
import {
  createPane,
  destroyPane,
  createBrowserPane,
  destroyBrowserPane,
  createDocPane,
  destroyDocPane,
  paneStatus,
  refreshPaneDailyTask
} from '@views/pane/pane'
import { createSqlPane, destroySqlPane } from '../screens/db-pane/db-pane'
import { createDiffPane, destroyDiffPane } from '../screens/diff-pane/diff-pane'
import { createFilePane, destroyFilePane } from '../screens/file-pane/file-pane'
import { createCodePane, destroyCodePane } from '../screens/code-pane/code-pane'
import { promptText } from '@views/components/dialog/prompt-text'
import { promptForm } from '@views/components/dialog/prompt-form'
import { promptConfirm } from '@views/components/dialog/confirm'
import { UITexts } from '@texts'
import { isLoadedTab } from '@views/lazy-load/lazy-load'
import { promptCloseActions } from '@views/components/dialog/prompt-close-actions'
import {
  removeWorktree,
  worktreeForCwd,
  findWorktreeNodeByPath,
  worktreeNodeForBranch,
  reconcileWorktrees,
  returnSlackWorktrees
} from '@services/worktrees'
import { norm } from '@services/domain/worktree-path'
import {
  worktreePathFor,
  buildWorktreeCommand,
  buildExistingWorktreeCommand,
  buildWorktreeSetupChain,
  collectWorktreeScripts,
  scriptStepId,
  WORKTREE_STEP_OSC
} from '@services/domain/worktree-command'
import {
  showWorktreeProgress,
  type WorktreeProgressHandle
} from '@views/components/worktree-progress/worktree-progress'
import { CREATE_STEPS, type ProgressStep } from '@views/components/worktree-progress/worktree-progress.store'
import { terminalService, fsService , paneService, gitService } from '@services'
import { dailyTaskRepo } from '@repositories'
import type { GitAction, DropMode, TabLaunch } from './commands.types'
import { createToastEl } from './toast'
import { refitDockedPane } from '@views/terminal/popout-geometry'

function focusActivePane(): void {
  if (state.activePaneId) panes.get(state.activePaneId)?.term.focus()
}

// cwd of the currently active terminal, so a new terminal opens in the same
// place. Null falls back to the home dir (handled in the main process).
function activeCwd(): string | undefined {
  return (state.activePaneId ? panes.get(state.activePaneId)?.cwd : null) ?? undefined
}

// The cached pane.cwd only refreshes periodically, so a split right after `cd`
// could inherit a stale directory. Query the pty for its live cwd, caching the
// result, and fall back to the cached value if the lookup fails.
async function liveCwd(paneId: string | null | undefined): Promise<string | undefined> {
  if (!paneId) return undefined
  try {
    const info = await paneService.info(paneId)
    if (info?.cwd) {
      const p = panes.get(paneId)
      if (p) p.cwd = info.cwd
      return info.cwd
    }
  } catch {
    /* fall through to the cached cwd */
  }
  return panes.get(paneId)?.cwd ?? undefined
}

// Drop the selection so the content area falls back to its start screen (the
// composer + New Terminal / Open Project). The terminals stay open in the sidebar —
// this only deselects. Same state the app launches in.
export function showStartScreen(): void {
  state.activeTabId = null
  state.activePaneId = null
  requestSidebar()
  renderContent()
}

// ---- Creating ----

export async function newTab(
  parentFolderId?: string | null,
  cwd?: string
): Promise<{ tab: TabNode; paneId: string }> {
  const n = allTabs(state.tree).length + 1
  return createTab(parentFolderId, { title: 'zsh ' + n, cwd })
}

// A terminal that auto-runs the Claude Code CLI in its starting directory.
export async function newClaudeTab(
  parentFolderId?: string | null,
  cwd?: string
): Promise<{ tab: TabNode; paneId: string }> {
  return createTab(parentFolderId, {
    // 'Claude' is just the starting label; leave the tab unlocked so the Claude
    // session title (a /rename inside the session) drives the sidebar label. The
    // terminal's own OSC title can't clobber it — onPaneTitle ignores OSC titles
    // for Claude panes. A manual sidebar rename still locks it (setNodeName).
    title: 'Claude',
    command: 'claude',
    claude: true,
    cwd
  })
}

// Bake the pane's stableId in as Claude's --session-id, unifying the two ids: the
// pane UUID (CRAFTERM_PANE_ID), the plan-file owner tag (`--pane-<stableId>`) and
// the Claude session id all become the SAME value. PATH/alias/.zshrc-proof —
// Crafterm tells Claude which id to use instead of relying on a shim winning
// command resolution. The id is already persisted via the pane's stableId, so
// restore (`claude --resume <stableId>`) and the sidebar map this pane to its
// exact session with zero ambiguity, and the post-spawn session-capture polling
// is unnecessary for these launches. Skips launches that already select a session
// (--resume/-c/--session-id) or print mode, and anything not launching `claude`.
const CLAUDE_LAUNCH_RE = /(^|\s|&&|\|\||;|\|)claude(\s|$)/
function withClaudeSessionId(command: string, paneId: string): string {
  const pane = panes.get(paneId)
  if (!pane) return command
  if (/--resume\b|--continue\b|(^|\s)-[rc](\s|$)|--session-id\b|(^|\s)-p(\s|$)|--print\b/.test(command)) {
    return command
  }
  const m = CLAUDE_LAUNCH_RE.exec(command)
  if (!m) return command
  const sid = pane.stableId // unify: Claude session id === pane stableId
  pane.claude = true
  pane.claudeSessionId = sid
  pane.claudeSessionLocked = true
  persistence.save()
  const at = m.index + m[1].length + 'claude'.length
  return command.slice(0, at) + ` --session-id ${sid}` + command.slice(at)
}

// Single-quote a string for safe pasting into a zsh command line (newlines are
// preserved literally inside single quotes; embedded quotes are escaped).
function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

// Open a Claude terminal in `cwd` (nested under the given project/folder),
// seeded with an initial prompt and titled by `lockedTitle` (e.g. an issue key).
// The locked title means the Claude session's own /rename won't override it.
// `isPlanMode` starts the session in Claude's plan mode (it plans before touching
// anything) instead of building straight away. `launch` sets the session's model and
// effort (`--model` / `--effort`); null or absent means Claude's default. Resolves to
// the new tab's id.
export async function openClaudeWithPrompt(
  parentFolderId: string | null,
  cwd: string,
  prompt: string,
  lockedTitle: string,
  dailyTaskId?: string,
  isPlanMode = false,
  launch: TabLaunch & { model?: ClaudeModel | null; effort?: ClaudeEffort | null } = {}
): Promise<string> {
  const flags = claudeLaunchFlags({ isPlanMode, model: launch.model, effort: launch.effort })
  const { tab } = await createTab(parentFolderId, {
    title: lockedTitle,
    titleLocked: true,
    command: `claude${flags} ${shQuote(prompt)}`,
    claude: true,
    cwd,
    dailyTaskId,
    paneStableId: launch.paneStableId,
    isBackground: launch.isBackground,
    onOpened: launch.onOpened
  })
  return tab.id
}

interface GroupPaneOptions extends TabLaunch {
  title: string
  titleLocked?: boolean
  claude?: boolean
  cwd?: string
  dailyTaskId?: string
}

// Spawn the first terminal of a new tab or page in the given sidebar group: the
// group's env and shell, its project tag, the Claude flags, a locked title and a
// daily task. Resolves to the new pane id; the caller places it in a layout.
async function spawnGroupPane(parentFolderId: string | null | undefined, opts: GroupPaneOptions): Promise<string> {
  const folder = parentFolderId ? folderNodeById(parentFolderId) : null
  let env = folder?.env ? parseEnvLines(folder.env) : undefined
  // Inside an iOS worktree, inject CRAFTERM_IOS_SCRIPT + IOSWT_* so terminals (and
  // the /run-on-device skill) can build this worktree correctly (todo23).
  const iosEnv = parentFolderId ? await iosWorktreeEnvFor(parentFolderId) : null
  if (iosEnv) env = { ...(env ?? {}), ...iosEnv }
  const paneId = await createPane(opts.cwd ?? activeCwd(), {
    env,
    shell: folder?.shell?.trim() || undefined,
    stableId: opts.paneStableId
  })
  // If the new tab is nested inside (or directly under) a ProjectNode, tag the
  // pane so the action menu can surface that project's run commands.
  const ownerProject = parentFolderId ? projectOf(state.tree, parentFolderId) : null
  if (ownerProject) {
    const p = panes.get(paneId)
    if (p) p.projectId = ownerProject.id
  }
  if (opts.claude) {
    const p = panes.get(paneId)
    if (p) {
      p.claude = true
      // Baseline so the session-id capture only adopts ids that appear AFTER
      // this pane spawns claude — avoids stealing a sibling pane's id when
      // multiple Claude panes share a cwd.
      p.claudeSpawnedAt = Date.now()
      p.claudeSessionLocked = false
    }
  }
  // A locked title (e.g. a daily-task issue key) must also lock the pane so the
  // Claude session's own /rename can't override it (applyClaudeSessionTitle bails
  // on pane.titleLocked).
  if (opts.titleLocked) {
    const p = panes.get(paneId)
    if (p) {
      p.title = opts.title
      p.titleLocked = true
      p.htitle.textContent = opts.title
    }
  }
  if (opts.dailyTaskId) {
    const p = panes.get(paneId)
    if (p) {
      p.dailyTaskId = opts.dailyTaskId
      refreshPaneDailyTask(paneId)
    }
  }
  return paneId
}

// Type the launch command into a freshly spawned group pane. The container's
// *startup* — a small shell init the user wants on every new terminal in this
// group — always runs first. An explicit command (e.g. "claude" for a Claude tab,
// or a project's `command` via `openProject`) is chained after it, so the startup
// still applies: `startup && claude`. The project's `command` is NOT auto-applied by
// plain cmd+T (no command): that must give a vanilla terminal; cmd+shift+T opens
// claude explicitly.
function runLaunchCommand(parentFolderId: string | null | undefined, paneId: string, command?: string): void {
  const folder = parentFolderId ? folderNodeById(parentFolderId) : null
  const containerCmd = folder?.startup?.trim() || undefined
  const built = command && containerCmd ? `${containerCmd} && ${command}` : (command ?? containerCmd)
  // Bake in a deterministic --session-id whenever the command launches Claude —
  // covers cmd+shift+T, "New Claude terminal", and a project whose command is
  // `claude` (see withClaudeSessionId). A no-op for non-Claude commands.
  const line = built ? withClaudeSessionId(built, paneId) : built
  // Let the login shell finish its init before injecting the command.
  if (line) setTimeout(() => terminalService.input(paneId, line + '\r'), 350)
}

async function createTab(
  parentFolderId: string | null | undefined,
  opts: GroupPaneOptions & { command?: string }
): Promise<{ tab: TabNode; paneId: string }> {
  const paneId = await spawnGroupPane(parentFolderId, opts)
  const tab: TabNode = {
    kind: 'tab',
    id: uid('t'),
    title: opts.title,
    titleLocked: !!opts.titleLocked,
    color: null,
    pinned: false,
    createdAt: nextCreatedAt(),
    ...singlePage({ type: 'leaf', paneId })
  }
  const list = parentFolderId ? folderChildren(parentFolderId) : state.tree
  list.push(tab)
  if (parentFolderId) {
    const r = findById(state.tree, parentFolderId)
    if (r && isContainer(r.node)) r.node.collapsed = false // reveal the new tab
  }
  const isBackground = opts.isBackground?.() ?? false
  if (!isBackground) {
    state.activeTabId = tab.id
    state.selectedNodeId = tab.id
    state.activePaneId = paneId
  }
  requestSidebar()
  if (!isBackground) {
    renderContent()
    focusActivePane()
  }
  persistence.save()
  runLaunchCommand(parentFolderId, paneId, opts.command)
  opts.onOpened?.({ tabId: tab.id, paneId, isBackground })
  return { tab, paneId }
}

function folderNodeById(id: string): FolderNode | ProjectNode | WorktreeNode | null {
  const r = findById(state.tree, id)
  return r && isContainer(r.node) ? r.node : null
}

function parseEnvLines(raw: string): Record<string, string> | undefined {
  const env: Record<string, string> = {}
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const eq = t.indexOf('=')
    if (eq <= 0) continue
    env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim()
  }
  return Object.keys(env).length ? env : undefined
}

// A new terminal (or Claude session) that lands where the active terminal is: the
// same sidebar group as its tab and the pane's live cwd. Used by the side-by-side
// strip's "+" buttons to grow the tiled view. Null when no terminal is active.
export async function newTabBesideActive(
  claude: boolean
): Promise<{ tab: TabNode; paneId: string } | null> {
  const activeTab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
  if (!activeTab) return null
  const located = findById(state.tree, activeTab.id)
  const folderId = located ? folderIdOfList(located.parent) : null
  const cwd = await liveCwd(state.activePaneId)
  return claude ? newClaudeTab(folderId, cwd) : newTab(folderId, cwd)
}

// Cmd+T: create the terminal inside the currently selected group. A folder
// selection drops it inside that folder; a tab selection drops it next to that
// tab (same group); no selection falls back to the root.
export async function newTabInContext(): Promise<void> {
  await newTab(contextFolderId())
}

// Cmd+Shift+T: same context resolution, but a Claude terminal.
export async function newClaudeTabInContext(): Promise<void> {
  await newClaudeTab(contextFolderId())
}

export function contextFolderId(): string | null {
  const id = state.selectedNodeId
  if (!id) return null
  const r = findById(state.tree, id)
  if (!r) return null
  if (isContainer(r.node)) return r.node.id
  return folderIdOfList(r.parent)
}

// Open a project as a new terminal: cwd = project.path, runs its command.
// Accepts either an existing ProjectNode (picker, sidebar) or a path-based spec
// (worktree picker — the path may not yet have a node, so one is created).
export async function openProject(
  p: ProjectNode | {
    name: string
    path: string
    command?: string
    group?: string
    startup?: string
    env?: string
    shell?: string
  },
  parentFolderId?: string | null
): Promise<void> {
  const proj = resolveProjectNode(p)
  const parentId = parentFolderId ?? proj.id
  await createTab(parentId, {
    title: proj.name,
    cwd: proj.path,
    command: proj.command && proj.command.trim() ? proj.command.trim() : undefined
  })
}

// Return the existing ProjectNode for this input, or create+attach a new one at
// the tree root. Used by openProject + run/feature flows that can be entered
// from a path-only context (worktree picker).
function resolveProjectNode(
  p:
    | ProjectNode
    | {
        name: string
        path: string
        command?: string
        group?: string
        startup?: string
        env?: string
        shell?: string
        apps?: Application[]
      }
): ProjectNode {
  if ('kind' in p && p.kind === 'project') return p
  const existing = findProjectByPath(state.tree, p.path)
  if (existing) return existing
  const proj = makeProject(uid('p'), p.name, p.path)
  if (p.command) proj.command = p.command
  if (p.group) proj.group = p.group
  if (p.startup) proj.startup = p.startup
  if (p.env) proj.env = p.env
  if (p.shell) proj.shell = p.shell
  if (p.apps && p.apps.length) proj.apps = p.apps.map((a) => ({ ...a }))
  state.tree.push(proj)
  return proj
}

// Resolve an application's working directory: empty = the project path; absolute
// (/ or ~) used as-is; otherwise relative to the project path.
export function resolveAppPath(projectPath: string, appPath?: string): string {
  const a = (appPath ?? '').trim()
  if (!a) return projectPath
  if (a.startsWith('/') || a.startsWith('~')) return a
  return projectPath.replace(/\/+$/, '') + '/' + a.replace(/^\.\//, '')
}

// Run a set of a project's applications for an environment, under the project's
// sidebar node. Each app's `opensAs` decides placement: 'split' apps share one
// tiled tab (a row split); 'tab' apps each open as their own tab. The
// environment is never a node — only a label on the tab/pane title.
export async function runApplications(
  project: ProjectNode,
  env: string,
  apps: Application[]
): Promise<void> {
  const runnable = apps.filter((a) => (a.commands?.[env] ?? '').trim())
  if (!runnable.length) return

  const parentId: string = project.id

  const projEnv = project.env ? parseEnvLines(project.env) : undefined
  const shell = project.shell?.trim() || undefined
  const startup = project.startup?.trim()
  const toRun: { paneId: string; cmd: string }[] = []
  const spawn = async (app: Application): Promise<string> => {
    const paneId = await createPane(resolveAppPath(project.path, app.path), { env: projEnv, shell })
    const p = panes.get(paneId)
    if (p) {
      p.title = `${app.name} · ${env}`
      p.titleLocked = true
      p.htitle.textContent = p.title
      p.projectId = project.id
      p.appId = app.id
    }
    // Run the project's startup (e.g. `nvm use`) first, chained with the app's
    // dev command so both run in order in the same shell.
    const dev = app.commands[env].trim()
    toRun.push({ paneId, cmd: startup ? `${startup} && ${dev}` : dev })
    return paneId
  }

  const list = parentId ? folderChildren(parentId) : state.tree
  let firstTabId: string | null = null
  let firstPaneId: string | null = null
  const pushTab = (title: string, root: LayoutNode): void => {
    const tab: TabNode = {
      kind: 'tab',
      id: uid('t'),
      title,
      titleLocked: true,
      color: null,
      pinned: false,
      createdAt: nextCreatedAt(),
      ...singlePage(root)
    }
    list.push(tab)
    if (!firstTabId) {
      firstTabId = tab.id
      firstPaneId = firstPaneOf(root)
    }
  }

  // 'split' (default) apps tile into one tab; 'tab' apps each get their own tab.
  const splitApps = runnable.filter((a) => (a.opensAs ?? 'split') !== 'tab')
  const tabApps = runnable.filter((a) => (a.opensAs ?? 'split') === 'tab')

  if (splitApps.length) {
    const leaves: LayoutNode[] = []
    for (const app of splitApps) leaves.push({ type: 'leaf', paneId: await spawn(app) })
    const root: LayoutNode =
      leaves.length === 1
        ? leaves[0]
        : { type: 'split', dir: 'row', sizes: leaves.map(() => 1), children: leaves }
    pushTab(`${project.name} · ${env}`, root)
  }
  for (const app of tabApps) {
    pushTab(`${app.name} · ${env}`, { type: 'leaf', paneId: await spawn(app) })
  }

  if (parentId) {
    const r = findById(state.tree, parentId)
    if (r && isContainer(r.node)) r.node.collapsed = false
  }
  if (firstTabId) {
    state.activeTabId = firstTabId
    state.selectedNodeId = firstTabId
  }
  if (firstPaneId) state.activePaneId = firstPaneId
  requestSidebar()
  renderContent()
  focusActivePane()
  persistence.save()
  // let each login shell finish init before injecting its command
  for (const { paneId, cmd } of toRun) {
    setTimeout(() => terminalService.input(paneId, cmd + '\r'), 350)
  }
}

// Feature-setup: create a feature folder (marked as a worktree) under the project
// and open the selected applications inside it. Apps flagged for a worktree run
// the user's `run-create-worktree <branch> <base>` first (chained), so the dev
// command runs in the new worktree.
export async function createFeature(
  project: ProjectNode,
  opts: { branch: string; base: string; env: string; apps: { app: Application; worktree: boolean }[] }
): Promise<void> {
  const env = opts.env
  const selected = opts.apps.filter((x) => (x.app.commands?.[env] ?? '').trim())
  // No apps is fine — we still create the feature folder so the user has a
  // visible container to drop terminals into.
  const branch = opts.branch.trim() || project.name
  const base = opts.base.trim() || 'main'

  const projectId: string = project.id
  project.collapsed = false

  // the feature folder (a worktree-marked folder) under the project
  const folder = makeFolder(uid('f'), branch)
  folder.feature = branch
  ;(projectId ? folderChildren(projectId) : state.tree).push(folder)

  const projEnv = project.env ? parseEnvLines(project.env) : undefined
  const shell = project.shell?.trim() || undefined
  const startup = project.startup?.trim()
  const toRun: { paneId: string; cmd: string }[] = []
  const spawn = async (app: Application, wantsWorktree: boolean): Promise<string> => {
    const paneId = await createPane(resolveAppPath(project.path, app.path), { env: projEnv, shell })
    const p = panes.get(paneId)
    if (p) {
      p.title = `${app.name} · ${branch}`
      p.titleLocked = true
      p.htitle.textContent = p.title
      p.projectId = project.id
      p.appId = app.id
    }
    // Chain: create the worktree (if requested) → project startup → dev command,
    // so each runs in order in the same shell.
    const dev = app.commands[env].trim()
    const parts: string[] = []
    // The worktree + its configured setup scripts run in a subshell, so this
    // terminal keeps the app's own directory for `startup && dev`.
    if (wantsWorktree) {
      parts.push(
        buildWorktreeSetupChain({
          repoRoot: norm(project.path),
          worktreePath: worktreePathFor(norm(project.path), branch),
          branch,
          base,
          global: settings.worktreeScripts,
          project: project.worktreeScripts
        })
      )
    }
    if (startup) parts.push(startup)
    parts.push(dev)
    toRun.push({ paneId, cmd: parts.join(' && ') })
    return paneId
  }

  const list = folderChildren(folder.id)
  let firstTabId: string | null = null
  let firstPaneId: string | null = null
  const pushTab = (title: string, root: LayoutNode): void => {
    const tab: TabNode = {
      kind: 'tab',
      id: uid('t'),
      title,
      titleLocked: true,
      color: null,
      pinned: false,
      createdAt: nextCreatedAt(),
      ...singlePage(root)
    }
    list.push(tab)
    if (!firstTabId) {
      firstTabId = tab.id
      firstPaneId = firstPaneOf(root)
    }
  }

  const splitApps = selected.filter((x) => (x.app.opensAs ?? 'split') !== 'tab')
  const tabApps = selected.filter((x) => (x.app.opensAs ?? 'split') === 'tab')

  if (splitApps.length) {
    const leaves: LayoutNode[] = []
    for (const x of splitApps) leaves.push({ type: 'leaf', paneId: await spawn(x.app, x.worktree) })
    const root: LayoutNode =
      leaves.length === 1
        ? leaves[0]
        : { type: 'split', dir: 'row', sizes: leaves.map(() => 1), children: leaves }
    pushTab(`${branch} · ${env}`, root)
  }
  for (const x of tabApps) {
    pushTab(`${x.app.name} · ${branch}`, { type: 'leaf', paneId: await spawn(x.app, x.worktree) })
  }

  if (firstTabId) {
    state.activeTabId = firstTabId
    state.selectedNodeId = firstTabId
  }
  if (firstPaneId) state.activePaneId = firstPaneId
  requestSidebar()
  renderContent()
  focusActivePane()
  persistence.save()
  for (const { paneId, cmd } of toRun) {
    setTimeout(() => terminalService.input(paneId, cmd + '\r'), 350)
  }
}

// Move a container (project or company folder) into a group/workspace by dragging
// it onto a group header. Empty group clears it ("Ungrouped").
export function setNodeGroup(id: string, group: string): void {
  const r = findById(state.tree, id)
  if (!r || !isContainer(r.node)) return
  const g = group.trim()
  r.node.group = g || undefined
  requestSidebar()
  persistence.save()
}

// Create a new project node. Optional `parentId` nests it under another
// container; otherwise it lands at the tree root.
export async function createProject(parentId?: string | null): Promise<void> {
  const values = await promptForm({
    title: 'New project',
    fields: [
      { key: 'name', label: 'Name', placeholder: 'Movve' },
      { key: 'path', label: 'Path', placeholder: '~/code/movve' },
      { key: 'command', label: 'Command (optional)', placeholder: 'claude' },
      { key: 'group', label: 'Group (optional)', placeholder: 'Work' }
    ],
    confirmText: 'Create'
  })
  if (!values) return
  const name = (values.name || '').trim()
  const path = (values.path || '').trim()
  if (!name || !path) return
  const command = (values.command || '').trim()
  const group = (values.group || '').trim()
  const proj = makeProject(uid('p'), name, path)
  if (command) proj.command = command
  if (group) proj.group = group
  const list = parentId ? folderChildren(parentId) : state.tree
  list.push(proj)
  state.selectedNodeId = proj.id
  requestSidebar()
  persistence.save()
}

// The folder that owns a sibling list (null when the list is the tree root).
function folderIdOfList(list: SidebarNode[]): string | null {
  if (list === state.tree) return null
  const find = (nodes: SidebarNode[]): string | null => {
    for (const n of nodes) {
      if (isContainer(n)) {
        if (n.children === list) return n.id
        const r = find(n.children)
        if (r) return r
      }
    }
    return null
  }
  return find(state.tree)
}

// Cmd+Shift+N: create the folder inside the selected group (like newTabInContext).
export async function newFolderInContext(): Promise<void> {
  await newFolder(contextFolderId())
}

export async function newFolder(parentFolderId?: string | null): Promise<void> {
  if (parentFolderId) {
    const depth = depthOfFolder(state.tree, parentFolderId)
    if (depth >= MAX_FOLDER_DEPTH) {
      flash(`Max folder depth is ${MAX_FOLDER_DEPTH}`)
      return
    }
  }
  const name = await promptText({
    title: 'New folder',
    label: 'Name',
    placeholder: 'Folder name',
    confirmText: 'Create'
  })
  if (name === null) return
  const folder = makeFolder(uid('f'), name)
  const list = parentFolderId ? folderChildren(parentFolderId) : state.tree
  list.push(folder)
  if (parentFolderId) {
    const r = findById(state.tree, parentFolderId)
    if (r && isContainer(r.node)) r.node.collapsed = false // reveal the new folder
  }
  state.selectedNodeId = folder.id
  requestSidebar()
  persistence.save()
}

function folderChildren(folderId: string): SidebarNode[] {
  const r = findById(state.tree, folderId)
  return r && isContainer(r.node) ? r.node.children : state.tree
}

// ---- Splitting / closing panes ----

export async function splitActivePane(dir: Dir): Promise<void> {
  if (!state.activeTabId || !state.activePaneId) return
  const newPaneId = await createPane(await liveCwd(state.activePaneId))
  if (placeSplit(newPaneId, dir)) focusActivePane()
}

// Split a specific pane (used by the pane ⋯ menu, which targets that pane).
export async function splitPane(paneId: string, dir: Dir): Promise<void> {
  const tab = findTabByPane(state.tree, paneId)
  const page = tab ? pageOfPane(tab, paneId) : null
  if (!tab || !page) return
  const newPaneId = await createPane(await liveCwd(paneId))
  page.root = splitInLayout(page.root, paneId, newPaneId, dir)
  tab.activePageId = page.id
  state.activeTabId = tab.id
  state.activePaneId = newPaneId
  renderContent()
  updateActive()
  updatePaneActive()
  focusActivePane()
  persistence.save()
}

// Open a project (path + optional command) as a split to the right of the active
// pane — the openProject behaviour, but inside the current tab instead of a new one.
export async function splitProjectRight(
  p:
    | ProjectNode
    | { name: string; path: string; command?: string; env?: string; shell?: string }
): Promise<void> {
  if (!state.activeTabId || !state.activePaneId) return
  const newPaneId = await createPane(p.path, {
    env: p.env ? parseEnvLines(p.env) : undefined,
    shell: p.shell?.trim() || undefined
  })
  const command = p.command && p.command.trim() ? p.command.trim() : undefined
  const pane = panes.get(newPaneId)
  if (pane && command && /\bclaude\b/.test(command)) {
    pane.claude = true
    pane.claudeSpawnedAt = Date.now()
    pane.claudeSessionLocked = false
  }
  if (pane && 'kind' in p && p.kind === 'project') pane.projectId = p.id
  if (placeSplit(newPaneId, 'row')) {
    focusActivePane()
    if (command) setTimeout(() => terminalService.input(newPaneId, command + '\r'), 350)
  }
}

// Drag-to-rearrange: drop `dragId` onto a zone of `targetId` to re-lay-out.
export function movePaneByDrop(dragId: string, targetId: string, zone: string): void {
  const dir: Dir = zone === 'left' || zone === 'right' ? 'row' : 'col'
  const before = zone === 'left' || zone === 'top'
  // In the side-by-side view the tiles come from different tabs, so the drop
  // rearranges the view's own layout (todomraex8usk1) — never a tab's.
  if (isSideBySide()) {
    if (!moveSideBySidePane(dragId, targetId, dir, before)) return
    renderContent()
    selectPane(dragId)
    return
  }
  const tab = findTabByPane(state.tree, targetId)
  const page = tab ? pageOfPane(tab, targetId) : null
  if (!page || dragId === targetId || !layoutContains(page.root, dragId)) return
  const newRoot = movePaneInLayout(page.root, dragId, targetId, dir, before)
  if (!newRoot) return
  page.root = newRoot
  renderContent()
  selectPane(dragId)
  persistence.save()
}

// Open a file in a new split pane by running the user's IDE command against it.
// Used by the Files tab when the user clicks a non-markdown file. Inherits the
// active pane's live cwd so relative paths inside the editor resolve correctly.
export async function splitWithIde(absPath: string): Promise<void> {
  if (!state.activeTabId || !state.activePaneId) return
  const cwd = await liveCwd(state.activePaneId)
  const newPaneId = await createPane(cwd)
  if (!placeSplit(newPaneId, 'row')) return
  focusActivePane()
  const ide = settings.commands.ide?.trim() || 'ide'
  // Single-quote the path so paths with spaces still work; escape embedded quotes.
  const quoted = `'${absPath.replace(/'/g, `'\\''`)}'`
  setTimeout(() => terminalService.input(newPaneId, `${ide} ${quoted}\r`), 350)
}

// Cmd+Shift+D: split the active pane and auto-run Claude in the new pane.
export async function splitActivePaneWithClaude(): Promise<void> {
  if (!state.activeTabId || !state.activePaneId) return
  const newPaneId = await createPane(await liveCwd(state.activePaneId))
  const p = panes.get(newPaneId)
  if (p) p.claude = true
  // Deterministic --session-id so this split maps to its own session (see
  // withClaudeSessionId), independent of PATH/alias/.zshrc.
  const command = withClaudeSessionId('claude', newPaneId)
  if (placeSplit(newPaneId, 'row')) {
    focusActivePane()
    setTimeout(() => terminalService.input(newPaneId, command + '\r'), 350)
  }
}

// Splits the active pane and drops `leafId` (a terminal or browser pane) beside it.
function placeSplit(leafId: string, dir: Dir): boolean {
  const tab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
  if (!tab || !state.activePaneId) return false
  const page = pageOfPane(tab, state.activePaneId) ?? activePage(tab)
  page.root = splitInLayout(page.root, state.activePaneId, leafId, dir)
  state.activePaneId = leafId
  renderContent()
  updateActive()
  persistence.save()
  return true
}


// A terminal link/path was clicked:
//   • http(s) URL        → embedded browser split pane
//   • .md/.mdx/.mdc file → built-in markdown viewer (in-app doc pane)
//   • code file          → `ide <path>` in a new split terminal
// Prompt for a URL (e.g. a GitHub PR) and open it in an embedded browser pane.
export async function openUrlInBrowser(): Promise<void> {
  const url = await promptText({
    title: 'Open in browser',
    label: 'URL (e.g. a GitHub PR)',
    placeholder: 'https://github.com/owner/repo/pull/123',
    confirmText: 'Open'
  })
  if (!url) return
  let target = url.trim()
  if (target && !/^https?:\/\//i.test(target)) target = 'https://' + target
  if (target) placeSplit(createBrowserPane(target), 'row')
}

// Cmd+click on a terminal link: a URL opens a browser pane, a file opens in-app (see
// link-target.ts for the routing rule).
export async function openLink(target: string): Promise<void> {
  if (linkTargetKind(target) === 'url') {
    placeSplit(createBrowserPane(target), 'row')
    return
  }
  // Resolve against the active cwd and its ancestors so a relative path that
  // already contains the project folder name (e.g. "pkg/docs/x.md" while cwd
  // is inside "pkg") still finds the file instead of opening a blank pane.
  const abs = await fsService.resolveFile(activeCwd() ?? '', target)
  if (!abs) {
    await promptConfirm({ title: 'File not found', message: target, confirmText: 'OK' })
    return
  }
  if (linkTargetKind(abs) === 'markdown') openMarkdownFile(abs)
  else openCodeEditor(abs)
}

// Open a fresh terminal tab rooted at `dir` (used by the Cmd+P folder picker).
export async function openTerminalInDir(dir: string): Promise<void> {
  const name = dir.replace(/\/+$/, '').split('/').pop() || 'zsh'
  await createTab(null, { title: name, cwd: dir })
}

// Open a new terminal tab and run a command (e.g. the editable openMyZsh).
export async function openTerminalRunning(command: string, title: string): Promise<void> {
  await createTab(null, { title, command })
}

// Open a new terminal at a specific directory and run a command there, without
// creating/attaching a sidebar project node (unlike openProject).
export async function runInDir(dir: string, command: string, title: string): Promise<void> {
  await createTab(null, { title, cwd: dir, command })
}

// Open a new terminal nested under a sidebar folder (e.g. a worktree folder), at
// `dir`, optionally running a command. Used by the worktree manager so terminals
// land inside the right worktree node rather than the ungrouped area.
export async function runInFolder(
  parentFolderId: string,
  dir: string,
  command: string | undefined,
  title: string
): Promise<void> {
  await createTab(parentFolderId, { title, cwd: dir, command })
}

// Resume a stored Claude conversation in a new terminal at its project cwd.
export async function resumeClaudeSession(
  sessionId: string,
  cwd: string | null,
  title: string
): Promise<void> {
  // If this session already lives in the tree, act on THAT node — never spawn a
  // duplicate `claude --resume` in the free area. An archived tab reactivates in
  // place (under its worktree, resuming Claude via buildLayout); a live one is
  // just selected. Either way the page that holds the session is the one opened
  // (an unloaded page loads first), not only the tab's active page.
  const hasSession = (id: string): boolean => panes.get(id)?.claudeSessionId === sessionId
  const existing = findPageByClaudeSession(state.tree, sessionId, hasSession)
  if (existing) {
    const livePane = existing.tab.status === 'archived' ? undefined : panesInLayout(existing.page.root).find(hasSession)
    if (livePane) selectPane(livePane)
    else selectPage(existing.tab.id, existing.page.id)
    return
  }
  // No node for it yet: drop the resumed session under the worktree that owns its
  // cwd, falling back to a top-level tab when the cwd isn't inside a managed
  // worktree (e.g. a main-checkout session).
  const owner = cwd ? worktreeForCwd(cwd) : null
  await createTab(owner?.node.id ?? null, {
    title,
    cwd: cwd ?? undefined,
    command: `claude --resume ${sessionId}`,
    claude: true
  })
  // Record the resumed session as a fallback, but DON'T lock it: `claude --resume`
  // continues under a NEW session id, and refreshPaneInfo must capture that fresh
  // id (createTab already set the claudeSpawnedAt baseline + left it unlocked) or
  // /rename records would land in a jsonl we never read.
  const p = state.activePaneId ? panes.get(state.activePaneId) : null
  if (p) {
    p.claudeSessionId = sessionId
    persistence.save()
  }
}

// Host a doc pane in a brand-new tab (its own page).
function hostDocInNewTab(id: string, title: string): void {
  const tab: TabNode = {
    kind: 'tab',
    id: uid('t'),
    title,
    titleLocked: true,
    color: null,
    pinned: false,
    createdAt: nextCreatedAt(),
    ...singlePage({ type: 'leaf', paneId: id })
  }
  state.tree.push(tab)
  state.activeTabId = tab.id
  state.activePaneId = id
  requestSidebar()
  renderContent()
}

// Host a doc pane: split the active pane, or create a tab if there's none.
function hostDoc(id: string, title: string): void {
  if (state.activeTabId && state.activePaneId) {
    placeSplit(id, 'row')
    return
  }
  hostDocInNewTab(id, title)
}

// Open a notebook markdown note (editable) in a split doc pane.
export function openNote(relPath: string): void {
  hostDoc(createDocPane(relPath), relPath.split('/').pop() || 'note')
}

// Open a SQL query pane next to the active pane (or in a fresh tab if none).
export function openSqlInSplit(opts: {
  connId?: string | null
  sql?: string
  fileName?: string | null
  autoRun?: boolean
} = {}): void {
  const id = createSqlPane(opts)
  hostDoc(id, 'SQL')
}

// Cmd+D in Database sidebar mode: opens an empty SQL pane.
export function splitActiveWithSql(): void {
  openSqlInSplit({})
}

// Open any markdown file on disk (read-only) — used by the Cmd+O finder.
export function openMarkdownFile(absPath: string): void {
  hostDoc(createDocPane(absPath, { absolute: true }), absPath.split('/').pop() || 'note')
}

// Open a markdown file as a NEW TAB in the same group (sibling list) as an
// originating terminal pane — used to auto-surface a freshly created plan so the
// user can review it. Falls back to a top-level tab when the origin is gone.
export function openMarkdownInGroup(originPaneId: string, absPath: string): void {
  const docId = createDocPane(absPath, { absolute: true })
  const tab: TabNode = {
    kind: 'tab',
    id: uid('t'),
    title: absPath.split('/').pop() || 'plan',
    titleLocked: true,
    color: null,
    pinned: false,
    createdAt: nextCreatedAt(),
    ...singlePage({ type: 'leaf', paneId: docId })
  }
  const originTab = findTabByPane(state.tree, originPaneId)
  const loc = originTab ? findById(state.tree, originTab.id) : null
  if (loc) loc.parent.splice(loc.index + 1, 0, tab)
  else state.tree.push(tab)
  state.activeTabId = tab.id
  state.activePaneId = docId
  requestSidebar()
  renderContent()
}

// Open a PR's diff as an in-app pane. Captures the active terminal first so the
// selection-send target survives the diff pane stealing focus on open.
export function openPrDiff(cwd: string, prNumber: number, title: string): void {
  const targetPaneId =
    state.activePaneId && panes.has(state.activePaneId) ? state.activePaneId : null
  hostDoc(createDiffPane({ cwd, prNumber, title, targetPaneId }), `${title} diff`)
}

// Open a file (read-only) in a line-selectable viewer pane. Captures the active
// terminal first so the selection-send target survives the new pane stealing
// focus on open.
export function openFileViewer(absPath: string): void {
  const targetPaneId =
    state.activePaneId && panes.has(state.activePaneId) ? state.activePaneId : null
  hostDoc(createFilePane({ path: absPath, targetPaneId }), absPath.split('/').pop() || 'file')
}

// First real terminal pane inside a tab's active page (skips doc/code/sql/etc panes).
function terminalPaneOf(tab: TabNode): string | null {
  for (const pid of panesInLayout(activeRoot(tab))) if (panes.has(pid)) return pid
  return null
}

// First existing code editor pane inside a tab's active page.
function codePaneOf(tab: TabNode): string | null {
  for (const pid of panesInLayout(activeRoot(tab))) if (codePanes.has(pid)) return pid
  return null
}

// Open a file in the editable Monaco code editor pane (syntax highlight +
// Cmd+S save). Used by the Files tree. Behavior, anchored on the sidebar's
// active terminal tab (not whatever pane currently holds focus):
//   • newPage → always host the editor in a brand-new tab.
//   • reuse   → if the active tab already has a code editor, load the file there.
//   • else    → split a new editor beside that tab's terminal pane.
export function openCodeEditor(
  absPath: string,
  opts: { newPage?: boolean; line?: number } = {}
): void {
  const tab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
  if (opts.newPage || !tab) {
    hostDocInNewTab(
      createCodePane({ path: absPath, line: opts.line }),
      absPath.split('/').pop() || 'file'
    )
    return
  }
  const existing = codePaneOf(tab)
  if (existing) {
    codePanes.get(existing)?.openFile(absPath, opts.line)
    selectPane(existing)
    return
  }
  // Anchor the split on the tab's terminal so repeated clicks stay predictable.
  const term = terminalPaneOf(tab)
  if (term) state.activePaneId = term
  hostDoc(createCodePane({ path: absPath, line: opts.line }), absPath.split('/').pop() || 'file')
}

// Run a one-off command in a new split terminal beside the active pane.
export async function runInSplit(command: string): Promise<void> {
  const paneId = await createPane(activeCwd())
  if (placeSplit(paneId, 'row')) {
    focusActivePane()
    setTimeout(() => terminalService.input(paneId, command + '\r'), 350)
  }
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

// Close a pane, but confirm first if it's running a process (user-initiated).
export async function confirmAndClosePane(paneId: string): Promise<void> {
  const p = panes.get(paneId)
  if (p && paneStatus(p) === 'running') {
    const ok = await promptConfirm({
      title: 'Close terminal?',
      message: 'A process is still running in this terminal. Close anyway?',
      confirmText: 'Close'
    })
    if (!ok) return
  }
  // Gather close-time actions: an unfinished daily task to mark done (todo50),
  // and a git worktree this terminal lives in to remove. When either applies,
  // show a single modal with switches (both ON by default) rather than closing
  // silently — the user can flip a switch off to skip that action.
  const task = p?.dailyTaskId
    ? dailyTaskRepo.getAll().find((t) => t.id === p.dailyTaskId && t.status !== 'done')
    : undefined
  const wt = p?.cwd ? worktreeForCwd(p.cwd) : null

  if (task || wt) {
    const res = await promptCloseActions({
      title: 'Close terminal?',
      confirmText: 'Close',
      task: task ? { issueKey: task.issueKey, title: task.title } : undefined,
      worktree: wt ? { branch: wt.node.branch, path: wt.path } : undefined
    })
    if (!res) return // cancelled — keep the terminal open
    if (task && res.markDone) {
      task.status = 'done'
      task.updatedAt = Date.now()
      persistence.save()
    }
    if (wt && res.deleteWorktree) {
      const removed = await removeWorktree(wt.project, wt.path, { force: true, skipConfirm: true })
      // On success archiveWorktreeNode already tore down this pane (and any
      // siblings under the worktree); nothing left to close.
      if (removed) return
    }
  }

  closePane(paneId)
}

// Move a terminal pane into its own window. The leaf stays in the layout tree
// (shown as a placeholder) and is saved as popped out, so a restart reopens the
// pop-out at its last position; the live xterm lives in the pop-out window,
// which adopts the same PTY. Pop-out only supports plain terminal panes (not
// browser/doc panes).
export function popOutPane(paneId: string): void {
  if (!panes.has(paneId) || poppedOut.has(paneId)) return
  const p = panes.get(paneId)!
  poppedOut.add(paneId)
  openPopoutWindow(paneId)
  renderContent()
  requestSidebar() // the tab's row shows the pop-out mark
  persistence.save() // the leaf is now saved as popped out
}

// Open (or focus) the pop-out window of a pane, at its remembered bounds.
export function openPopoutWindow(paneId: string): void {
  const p = panes.get(paneId)
  if (!p) return
  void terminalService.popoutOpen(paneId, p.title || 'Terminal', p.stableId, p.popoutBounds)
}

// A pop-out window moved or resized: remember where it is so a restart (or the
// next pop-out of this pane) reopens it in the same place.
export function rememberPopoutBounds(paneId: string, bounds: PopoutBounds): void {
  const p = panes.get(paneId)
  if (!p) return
  p.popoutBounds = bounds
  if (poppedOut.has(paneId)) persistence.save()
}

// Bring a popped-out pane back into the main window: close its pop-out window
// (the PTY keeps running) and show the pane again in its place in the layout.
export function dockPane(paneId: string): void {
  if (!poppedOut.has(paneId)) return
  poppedOut.delete(paneId)
  terminalService.popoutDock(paneId)
  persistence.save() // the leaf is no longer saved as popped out
  renderContent() // put the pane back in the DOM before selectPane focuses it
  selectPane(paneId)
  requestSidebar() // the tab's row drops its pop-out mark
  const p = panes.get(paneId)
  if (p) requestAnimationFrame(() => refitDockedPane(p)) // once the pane has its box again
}

// The pop-out window confirmed its close: drop the placeholder and kill the pane.
export function killPoppedPane(paneId: string): void {
  if (!poppedOut.has(paneId)) return
  poppedOut.delete(paneId)
  closePane(paneId)
}

// Preserve a live page's layout — with stableIds and bindings — in dormantRoot, dock
// its pop-out windows and kill its PTYs. The live root becomes an empty placeholder
// until the page is loaded again.
function dormantizePage(page: TabPage): void {
  // An empty page has nothing to stop; its saved layout is the empty marker.
  if (isEmptyPage(page)) {
    page.dormantRoot = savedEmptyPage(page)
    return
  }
  // A closed or unloaded session does not keep its pop-out windows: close them first,
  // so the dormant layout is saved docked and loading it opens no windows.
  panesInLayout(page.root).forEach((id) => {
    if (poppedOut.delete(id)) terminalService.popoutDock(id)
  })
  page.dormantRoot = persistence.serializeLayout(page.root)
  panesInLayout(page.root).forEach((id) => {
    destroyPane(id)
    terminalService.kill(id)
  })
  page.root = emptyLayout()
}

// Archive a terminal session (never delete): preserve every page's layout in its
// dormantRoot for later reactivation, kill its PTYs, and leave the node in the tree
// with status 'archived' (hidden from the sidebar). An unloaded page already holds
// its layout in dormantRoot and has no live panes, so that layout is kept as it is.
export function archiveTab(tab: TabNode): void {
  for (const page of tab.pages) {
    if (!page.unloaded) dormantizePage(page)
    page.unloaded = false
  }
  tab.status = 'archived'
}

// Unload a loaded terminal session: the terminals of every page stop, the layouts are
// kept for a later click, and the row stays in the sidebar, dimmed. Selects nothing.
export function unloadTab(tab: TabNode): void {
  for (const page of tab.pages) {
    if (!page.unloaded) dormantizePage(page)
    page.unloaded = true
  }
}

// Context-menu "Unload terminal": asks first, then unloads the tab and refreshes.
export async function confirmAndUnloadTab(tabId: string): Promise<void> {
  const tab = findTab(state.tree, tabId)
  if (!tab || !isLoadedTab(tab)) return
  const ok = await promptConfirm({
    title: UITexts.Sidebar.unload.title,
    message: UITexts.Sidebar.unload.message,
    confirmText: UITexts.Sidebar.unload.confirm
  })
  // The tab may have been archived or unloaded while the prompt was open.
  if (!ok || !isLoadedTab(tab)) return
  unloadTabNow(tab)
}

// Unloads a loaded tab now and refreshes the UI. Any confirmation is the caller's.
export function unloadTabNow(tab: TabNode): void {
  unloadTab(tab)
  fixActiveAfterChange()
  requestSidebar()
  renderContent()
  focusActivePane()
  persistence.save()
}

// `keepPage`: the page stays (empty) even when this was the last pane of a
// single-page tab that hosts no terminal (Close page keeps the last page).
export function closePane(paneId: string, opts: { keepPage?: boolean } = {}): void {
  poppedOut.delete(paneId)

  // A background-process VIEW: tear down only the view (xterm/DOM). The PTY keeps
  // running in main (close ≠ kill); reopening re-attaches and replays the buffer.
  const viewPane = panes.get(paneId)
  if (viewPane?.isProcessView) {
    destroyPane(paneId)
    const t = findTabByPane(state.tree, paneId)
    const page = t ? pageOfPane(t, paneId) : null
    if (t && page) dropPaneFromPage(t, page, paneId, opts.keepPage === true)
    fixActiveAfterChange()
    requestSidebar()
    renderContent()
    focusActivePane()
    persistence.save()
    return
  }

  const isTerminalPane =
    !browsers.has(paneId) &&
    !docs.has(paneId) &&
    !sqlPanes.has(paneId) &&
    !diffPanes.has(paneId) &&
    !filePanes.has(paneId) &&
    !codePanes.has(paneId)
  const owningTab = findTabByPane(state.tree, paneId)
  const closedTerminal = isTerminalPane ? panes.get(paneId) : undefined
  const closedSession =
    closedTerminal?.claude && closedTerminal.claudeSessionId
      ? { id: closedTerminal.claudeSessionId, cwd: closedTerminal.cwd || undefined }
      : null

  if (browsers.has(paneId)) {
    destroyBrowserPane(paneId)
  } else if (docs.has(paneId)) {
    destroyDocPane(paneId)
  } else if (sqlPanes.has(paneId)) {
    destroySqlPane(paneId)
  } else if (diffPanes.has(paneId)) {
    destroyDiffPane(paneId)
  } else if (filePanes.has(paneId)) {
    destroyFilePane(paneId)
  } else if (codePanes.has(paneId)) {
    destroyCodePane(paneId)
  } else {
    // Permanent close of this one pane (its tab keeps other panes): its statusline
    // file and cached reading go with it. Unload and archive never reach this branch.
    const closed = panes.get(paneId)
    destroyPane(paneId)
    terminalService.kill(paneId)
    if (closed?.stableId) forgetStatuslineCtx(closed.stableId)
  }

  // A terminal's page stays when its last pane closes: it shows the empty-page panel
  // and the tab stays in the sidebar (it closes only from the sidebar).
  const owningPage = owningTab ? pageOfPane(owningTab, paneId) : null
  if (owningTab && owningPage) {
    dropPaneFromPage(owningTab, owningPage, paneId, isTerminalPane || opts.keepPage === true)
    // The page's last pane was a Claude session: keep it resumable from the panel.
    if (closedSession && isEmptyPage(owningPage)) {
      owningPage.resumeClaudeSessionId = closedSession.id
      owningPage.resumeCwd = closedSession.cwd
    }
    if (state.activePaneId === paneId) state.activePaneId = pageFocusPane(owningPage)
  }
  fixActiveAfterChange()
  requestSidebar()
  renderContent()
  focusActivePane()
  persistence.save()
}

// Close panes that were built for a page that went away while they spawned. They are
// in no layout, so nothing else changes; a terminal's statusline file is kept, since
// its stableId may still live in a saved layout.
export function discardOrphanPanes(ids: string[]): void {
  for (const id of ids) {
    if (panes.has(id)) {
      destroyPane(id)
      terminalService.kill(id)
    } else if (id) {
      closePane(id)
    }
  }
}

// Take a closed pane out of its page's layout. The page's last pane leaves an empty
// page when `keepEmpty` is set or the tab has other pages; otherwise a single-page tab
// with nothing left (e.g. a tab that only hosted a doc) is dropped.
function dropPaneFromPage(tab: TabNode, page: TabPage, paneId: string, keepEmpty: boolean): void {
  const newRoot = removePaneFromLayout(page.root, paneId)
  if (newRoot) page.root = newRoot
  else if (keepEmpty || tab.pages.length > 1) page.root = emptyLayout()
  else removeNodeById(tab.id)
}

export function closeTab(tabId: string): void {
  const tab = findTab(state.tree, tabId)
  if (!tab) return
  // Archive (never delete) — keep the session recoverable.
  archiveTab(tab)
  fixActiveAfterChange()
  requestSidebar()
  renderContent()
  focusActivePane()
  persistence.save()
}

export function deleteFolder(folderId: string): void {
  const r = findById(state.tree, folderId)
  if (!r || r.node.kind !== 'folder') return
  if (r.node.slackProjectId) returnSlackWorktrees(r.node)
  // move children up into the folder's parent, then remove the (now empty) folder
  r.parent.splice(r.index, 1, ...r.node.children)
  fixActiveAfterChange()
  requestSidebar()
  persistence.save()
}

function removeNodeById(id: string): void {
  const r = findById(state.tree, id)
  if (r) r.parent.splice(r.index, 1)
}

function fixActiveAfterChange(): void {
  if (state.selectedNodeId && !findById(state.tree, state.selectedNodeId)) state.selectedNodeId = null
  const active = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
  if (active && isLoadedTab(active)) return
  const first = allTabs(state.tree).find(isLoadedTab) ?? null
  state.activeTabId = first?.id ?? null
  state.activePaneId = first ? firstPaneOf(activeRoot(first)) : null
}

// ---- Selection ----

export function selectTab(tabId: string): void {
  const tab = findTab(state.tree, tabId)
  if (!tab) return
  // Picking a terminal leaves the side-by-side view (todomraex8usk1).
  exitSideBySide()
  // An unloaded tab has no panes yet: load it, which selects it once its terminals exist.
  if (activePage(tab).unloaded) {
    void paneActions.reactivateTab(tabId)
    return
  }
  state.activeTabId = tabId
  state.selectedNodeId = tabId
  state.activePaneId = pageFocusPane(activePage(tab))
  renderContent()
  updateActive()
  focusActivePane()
}

// ---- Tab pages ----

// Show one page of a tab. A dormant page is loaded first; its load selects it.
export function selectPage(tabId: string, pageId: string): void {
  const tab = findTab(state.tree, tabId)
  const page = tab?.pages.find((p) => p.id === pageId)
  if (!tab || !page) return
  exitSideBySide()
  if (page.unloaded || tab.status === 'archived') {
    paneActions.loadPage(tabId, pageId)
    return
  }
  tab.activePageId = page.id
  state.activeTabId = tab.id
  state.selectedNodeId = tab.id
  state.activePaneId = pageFocusPane(page)
  requestSidebar()
  renderContent()
  updateActive()
  updatePaneActive()
  focusActivePane()
  persistence.save()
}

// Add an empty page to a tab and show it. The page offers Terminal / Claude terminal
// (the empty-page panel) until a terminal is opened on it.
export function addEmptyPage(tabId: string): void {
  const tab = findTab(state.tree, tabId)
  if (!tab || tab.status === 'archived') return
  const page = newTabPage(emptyLayout(), nextPageTitle(tab))
  tab.pages.push(page)
  selectPage(tab.id, page.id)
}

// Add an empty page to the active tab (the "New page" shortcut).
export function addEmptyPageToActiveTab(): void {
  if (state.activeTabId) addEmptyPage(state.activeTabId)
}

// Pages being filled right now, so a double click opens one terminal, not two.
const fillingPageIds = new Set<string>()

// Open the first terminal (or Claude terminal) on an empty page. It starts in the
// directory of the tab's first terminal, else the tab group's own path, and gets the
// group's env, shell and startup like a new tab in that group.
export async function fillEmptyPage(tabId: string, pageId: string, claude: boolean): Promise<void> {
  const tab = findTab(state.tree, tabId)
  const page = tab?.pages.find((p) => p.id === pageId)
  if (!tab || !page || !isEmptyPage(page) || fillingPageIds.has(page.id)) return
  fillingPageIds.add(page.id)
  const loc = findById(state.tree, tab.id)
  const folderId = loc ? folderIdOfList(loc.parent) : null
  // The Claude button resumes the session this page last held, in its directory.
  const resumeId = claude ? page.resumeClaudeSessionId : undefined
  let paneId: string
  try {
    paneId = await spawnGroupPane(folderId, {
      title: claude ? 'Claude' : tab.title,
      claude,
      cwd: (resumeId ? page.resumeCwd : undefined) ?? (await pageStartCwd(tab, folderId))
    })
  } finally {
    fillingPageIds.delete(page.id)
  }
  // The page may have been closed, its tab archived or the page filled while the
  // terminal spawned: then the new terminal has no home and is closed again.
  const liveTab = findTab(state.tree, tabId)
  if (!liveTab || liveTab.status === 'archived' || !liveTab.pages.includes(page) || !isEmptyPage(page)) {
    discardOrphanPanes([paneId])
    return
  }
  page.resumeClaudeSessionId = undefined
  page.resumeCwd = undefined
  page.root = { type: 'leaf', paneId }
  page.lastPaneId = paneId
  tab.activePageId = page.id
  state.activeTabId = tab.id
  state.selectedNodeId = tab.id
  state.activePaneId = paneId
  requestSidebar()
  renderContent()
  updateActive()
  updatePaneActive()
  focusActivePane()
  if (resumeId) {
    // Recorded as a fallback, not locked: `claude --resume` continues under a new
    // session id that refreshPaneInfo picks up (as in resumeClaudeSession).
    const p = panes.get(paneId)
    if (p) p.claudeSessionId = resumeId
  }
  persistence.save()
  runLaunchCommand(folderId, paneId, resumeId ? `claude --resume ${resumeId}` : claude ? 'claude' : undefined)
}

// Show the page `delta` steps from the active one in the active tab, wrapping around.
export function selectPageByOffset(delta: number): void {
  const tab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
  if (!tab || tab.pages.length < 2) return
  const at = tab.pages.findIndex((p) => p.id === tab.activePageId)
  const next = tab.pages[(Math.max(at, 0) + delta + tab.pages.length) % tab.pages.length]
  selectPage(tab.id, next.id)
}

// Show the page at a 0-based position of the active tab (Option+Cmd+1..9).
export function selectPageByIndex(index: number): void {
  const tab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
  const page = tab?.pages[index]
  if (tab && page) selectPage(tab.id, page.id)
}

export async function renamePage(tabId: string, pageId: string): Promise<void> {
  const page = findTab(state.tree, tabId)?.pages.find((p) => p.id === pageId)
  if (!page) return
  const name = await promptText({
    title: UITexts.Pages.rename.title,
    label: UITexts.Pages.rename.label,
    value: page.title,
    confirmText: UITexts.Pages.rename.confirm
  })
  const title = name?.trim()
  if (!title) return
  page.title = title
  requestSidebar()
  persistence.save()
}

// Move a page to a new position in its tab's page order.
export function movePage(tabId: string, pageId: string, toIndex: number): void {
  const tab = findTab(state.tree, tabId)
  const from = tab ? tab.pages.findIndex((p) => p.id === pageId) : -1
  if (!tab || from < 0) return
  const to = Math.max(0, Math.min(toIndex, tab.pages.length - 1))
  if (to === from) return
  const [page] = tab.pages.splice(from, 1)
  tab.pages.splice(to, 0, page)
  requestSidebar()
  persistence.save()
}

// A page whose terminals run: it can be unloaded. An empty page has nothing to stop.
export function isLoadedPage(page: TabPage): boolean {
  return !page.unloaded && !isEmptyPage(page)
}

// "Unload page": asks first, then stops the page's terminals and keeps its layout.
// When the page was on screen, the tab shows its next loaded page instead; a tab with
// no loaded page left is unloaded as a whole.
export async function confirmAndUnloadPage(tabId: string, pageId: string): Promise<void> {
  const tab = findTab(state.tree, tabId)
  const page = tab?.pages.find((p) => p.id === pageId)
  if (!tab || !page || tab.status === 'archived' || !isLoadedPage(page)) return
  const ok = await promptConfirm({
    title: UITexts.Pages.unload.title,
    message: UITexts.Pages.unload.message,
    confirmText: UITexts.Pages.unload.confirm
  })
  // The page may have been closed, unloaded or archived while the prompt was open.
  if (!ok || !isPageOpen(tabId, page) || !isLoadedPage(page)) return
  dormantizePage(page)
  page.unloaded = true
  if (tab.activePageId === page.id) {
    const shown = tab.pages.find((p) => !p.unloaded)
    if (shown) {
      tab.activePageId = shown.id
      if (state.activeTabId === tab.id) state.activePaneId = pageFocusPane(shown)
    } else {
      unloadTab(tab)
    }
  }
  fixActiveAfterChange()
  requestSidebar()
  renderContent()
  updateActive()
  updatePaneActive()
  focusActivePane()
  persistence.save()
}

// "Close page": closes the page's panes for good (after a prompt when it has any) and
// removes the page. The last page of a tab is not removed: it stays as an empty page.
export async function confirmAndClosePage(tabId: string, pageId: string): Promise<void> {
  const tab = findTab(state.tree, tabId)
  const page = tab?.pages.find((p) => p.id === pageId)
  if (!tab || !page || tab.status === 'archived') return
  if (!isEmptyPage(page)) {
    const ok = await promptConfirm({
      title: UITexts.Pages.close.title,
      message: UITexts.Pages.close.message,
      confirmText: UITexts.Pages.close.confirm
    })
    if (!ok || !isPageOpen(tabId, page)) return
  }
  closePage(tab, page)
}

// After a prompt: the page is still in its tab, and the tab still open (not archived).
function isPageOpen(tabId: string, page: TabPage): boolean {
  const tab = findTab(state.tree, tabId)
  return !!tab && tab.status !== 'archived' && tab.pages.includes(page)
}

function closePage(tab: TabNode, page: TabPage): void {
  // Live panes close one by one, as Cmd+W would close them; the last one leaves the
  // page empty. An unloaded page has no live panes: its saved layout goes with it.
  if (!page.unloaded) {
    for (const id of panesInLayout(page.root).filter(Boolean)) {
      if (poppedOut.delete(id)) terminalService.popoutDock(id)
      closePane(id, { keepPage: true })
    }
  }
  if (tab.pages.length > 1) {
    const at = tab.pages.indexOf(page)
    tab.pages.splice(at, 1)
    if (tab.activePageId === page.id) {
      const next = tab.pages[Math.min(at, tab.pages.length - 1)]
      if (state.activeTabId === tab.id) {
        selectPage(tab.id, next.id)
        return
      }
      tab.activePageId = next.id
    }
  } else {
    page.root = emptyLayout()
    page.dormantRoot = undefined
    page.unloaded = false
  }
  fixActiveAfterChange()
  requestSidebar()
  renderContent()
  updateActive()
  focusActivePane()
  persistence.save()
}

// Starting directory for a new terminal on a page: the live cwd of the tab's first
// terminal, else the path of the tab's group (project, worktree), else the active
// terminal's directory.
async function pageStartCwd(tab: TabNode, folderId: string | null): Promise<string | undefined> {
  const first = tabPaneIds(tab).find((id) => panes.has(id))
  if (first) return liveCwd(first)
  const group = folderId ? folderNodeById(folderId) : null
  if (group?.kind === 'project') return group.path
  if (group?.kind === 'worktree') return group.worktreePath
  if (group?.kind === 'folder' && group.worktreePath) return group.worktreePath
  return activeCwd()
}

// Mark a node (e.g. a folder) as the selection context without activating it.
export function selectNode(id: string): void {
  state.selectedNodeId = id
  updateActive()
}

export function selectPane(paneId: string): void {
  const tab = findTabByPane(state.tree, paneId)
  // Clicking a pane that is ON SCREEN in the side-by-side view just makes it the
  // active one — it must not collapse the view back to a single terminal
  // (todomraex8usk1). Any other pane (a notification jump, the switcher) does leave.
  const staysTiled = !!tab && isTabTiled(tab.id)
  if (!staysTiled) exitSideBySide()
  state.activePaneId = paneId
  const p = panes.get(paneId)
  if (p) p.attention = false
  let tabChanged = false
  if (tab) {
    const pageBefore = tab.activePageId
    activatePageOfPane(tab, paneId)
    const page = pageOfPane(tab, paneId)
    if (page) page.lastPaneId = paneId
    tabChanged = state.activeTabId !== tab.id || pageBefore !== tab.activePageId
    state.activeTabId = tab.id
    state.selectedNodeId = tab.id // clicking a pane also selects its terminal in the sidebar
    // If the pane lives in a different tab or page (e.g. jumped to from a notification
    // or the Claude dashboard), switch the visible content to it. In the tiled view
    // every pane is already on screen — re-rendering would only churn the DOM.
    if (tabChanged && !staysTiled) renderContent()
  }
  updateActive()
  updatePaneActive() // move the active-pane border so focus is visible
  requestStatuses()
  p?.term.focus()
  sqlPanes.get(paneId)?.focus()
  codePanes.get(paneId)?.focus()
  // A tab switch flips `display` on the container; xterm's textarea may not
  // accept focus until layout settles. Re-focus on the next frame so jumping
  // from a notification (or the Claude dashboard) actually lands on the pane.
  if (tabChanged && p) requestAnimationFrame(() => p.term.focus())
}

export function switchTabByIndex(index: number): void {
  const tab = allTabs(state.tree)[index]
  if (tab) selectTab(tab.id)
}

// Distribute every split in the active tab evenly. Splits get nested on every
// split-right/split-down (see splitInLayout), so a 3-pane row layout is really
// a row containing a row — setting every split to [1,1] would leave the outer
// pane at 50% and the inner two at 25% each. Merge consecutive same-direction
// splits first so all sibling panes in one direction share one parent and end
// up truly equal-sized; mixed-direction sub-areas keep their structure and
// equalize within themselves.
export function equalizePanes(): void {
  const tab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
  if (!tab) return
  const page = activePage(tab)
  page.root = flattenSameDirSplits(page.root)
  equalizeNode(page.root)
  renderContent()
  persistence.save()
}

function flattenSameDirSplits(node: LayoutNode): LayoutNode {
  if (node.type === 'leaf') return node
  const flattened = node.children.map(flattenSameDirSplits)
  const merged: LayoutNode[] = []
  for (const child of flattened) {
    if (child.type === 'split' && child.dir === node.dir) merged.push(...child.children)
    else merged.push(child)
  }
  if (merged.length === 1) return merged[0]
  return { type: 'split', dir: node.dir, sizes: merged.map(() => 1), children: merged }
}

function equalizeNode(node: LayoutNode): void {
  if (node.type === 'split') {
    node.sizes = node.children.map(() => 1)
    node.children.forEach(equalizeNode)
  }
}

// Markdown doc pane font (Cmd +/- when a doc pane is focused).
export function adjustDocFontSize(delta: number): void {
  settings.docFontSize = Math.max(10, Math.min(28, settings.docFontSize + delta))
  applyDocFont()
  persistence.save()
}

export function resetDocFontSize(): void {
  settings.docFontSize = 15
  applyDocFont()
  persistence.save()
}

// Cmd+Option+Arrow: move focus to the neighbouring pane in a given direction.
// At the edge it bridges to/from the sidebar (toward where the sidebar sits).
export function focusPaneInDirection(dir: 'left' | 'right' | 'up' | 'down'): void {
  const enterDir = settings.sidebar.orientation === 'left' ? 'right' : 'down'
  const backDir = settings.sidebar.orientation === 'left' ? 'left' : 'up'

  if (sidebarFocused()) {
    if (dir === enterDir) enterContentFromSidebar()
    return
  }

  const target = paneInDirection(dir)
  if (target) selectPane(target)
  else if (dir === backDir) focusSidebar() // no pane that way -> step into the sidebar
}

function sidebarFocused(): boolean {
  const sb = document.getElementById('sidebar')
  return !!sb && sb.contains(document.activeElement)
}

function focusSidebar(): void {
  document.getElementById('tab-list')?.focus()
}

function enterContentFromSidebar(): void {
  const els = Array.from(document.querySelectorAll<HTMLElement>('#content .pane-box'))
  if (!els.length) return
  const active = els.find((e) => e.dataset.paneId === state.activePaneId)
  // resume the active pane, otherwise the one nearest the sidebar
  const target =
    active ??
    els.reduce((a, b) => (b.getBoundingClientRect().left < a.getBoundingClientRect().left ? b : a))
  if (target.dataset.paneId) selectPane(target.dataset.paneId)
}

// The pane adjacent to the active one in `dir`, chosen from on-screen rects.
function paneInDirection(dir: 'left' | 'right' | 'up' | 'down'): string | null {
  const els = Array.from(document.querySelectorAll<HTMLElement>('#content .pane-box'))
  const active = els.find((e) => e.dataset.paneId === state.activePaneId)
  if (!active) return null
  const ar = active.getBoundingClientRect()
  const ax = ar.left + ar.width / 2
  const ay = ar.top + ar.height / 2

  let best: { id: string; score: number } | null = null
  for (const el of els) {
    if (el === active || !el.dataset.paneId) continue
    const r = el.getBoundingClientRect()
    const dx = r.left + r.width / 2 - ax
    const dy = r.top + r.height / 2 - ay
    let ok: boolean
    let primary: number
    let secondary: number
    if (dir === 'left') {
      ok = dx < -1
      primary = -dx
      secondary = Math.abs(dy)
    } else if (dir === 'right') {
      ok = dx > 1
      primary = dx
      secondary = Math.abs(dy)
    } else if (dir === 'up') {
      ok = dy < -1
      primary = -dy
      secondary = Math.abs(dx)
    } else {
      ok = dy > 1
      primary = dy
      secondary = Math.abs(dx)
    }
    if (!ok) continue
    const score = primary + secondary * 2 // prefer aligned and close
    if (!best || score < best.score) best = { id: el.dataset.paneId, score }
  }
  return best?.id ?? null
}

// ---- Worktree creation (the one path every entry point shares) ----

// The TabLaunch part applies to the 'tab' placement only.
export interface CreateWorktreeOptions extends TabLaunch {
  // Owning project, when known: supplies its own pre/post scripts on top of the
  // global ones. Null for a bare repo the sidebar has no project node for.
  project: ProjectNode | null
  repoRoot: string
  branch: string
  base: string
  // 'split' drops the terminal beside the active pane (pane menu); 'tab' opens a
  // new sidebar tab, which is then moved under the worktree node once it appears.
  placement: 'split' | 'tab'
  parentFolderId?: string | null
  title?: string
  // Command to run inside the worktree once the setup scripts are done (e.g. `claude …`).
  trailing?: string
  // Seed a Claude session in that same terminal instead of a raw `trailing`
  // command — the daily plan's "Run in worktree" (setup + Claude in one pane).
  claudePrompt?: string
  // The same with a prompt that is in a file, for text that must not be typed: a shell that is
  // still starting drops a long line, and the lines after it would lose their quotes.
  claudePromptFile?: string
  // Open nothing when the branch or its folder has a worktree already, instead of entering it.
  isNewOnly?: boolean
  isPlanMode?: boolean
  // Whole-session Claude flags for that seeded session (see claudeLaunchFlags).
  model?: ClaudeModel | null
  effort?: ClaudeEffort | null
  claude?: boolean
  titleLocked?: boolean
  dailyTaskId?: string
  // Fired once the new worktree has its sidebar node, before the terminal moves under it.
  onWorktreeNode?: (node: WorktreeNode) => void
  // Fired once the terminal exists and the chain has been typed — before the
  // worktree itself is confirmed. Lets a caller mark work as started without
  // waiting out the git + setup time.
  onTerminalOpened?: () => void
}

export interface CreateWorktreeOutcome {
  worktreePath: string
  nodeId: string | null
  paneId: string | null
  // The sidebar tab the terminal lives in ('tab' placement only; null for a split).
  tabId: string | null
  existed: boolean
}

// How long to wait for the new worktree to show up in `git worktree list` (the
// progress overlay's last step). `git worktree add` fetches its base first, so
// this is measured in seconds, not milliseconds.
const WORKTREE_MATERIALIZE_TIMEOUT_MS = 60_000
const WORKTREE_MATERIALIZE_POLL_MS = 800
// Backstop for the setup scripts: if the terminal never reports the last one
// finishing (a shell without the marker support, a script waiting on input), the
// overlay closes on its own rather than sitting over the app forever.
const WORKTREE_SCRIPTS_TIMEOUT_MS = 300_000

const SILENT_PROGRESS: WorktreeProgressHandle = {
  setStep: () => {},
  markStep: () => {},
  fail: async () => {},
  close: () => {}
}

// The overlay's rows for one creation: the fixed stages with the configured
// scripts slotted into the order they actually run. Each script is listed by its
// name (or its command when unnamed), with the command as the row detail.
function worktreeCreateSteps(pre: WorktreeScript[], post: WorktreeScript[]): ProgressStep[] {
  const row = (phase: 'pre' | 'post') => (s: WorktreeScript) => ({
    id: scriptStepId(phase, s),
    label: s.name.trim() || s.command.trim(),
    detail: s.name.trim() ? s.command.trim() : undefined
  })
  return [
    CREATE_STEPS[0], // looking for an existing worktree
    ...pre.map(row('pre')),
    CREATE_STEPS[1], // creating the worktree
    CREATE_STEPS[2], // adding it to the sidebar
    ...post.map(row('post'))
  ]
}

// Listen for the chain's step markers on a pane's terminal and drive the overlay
// from them. Returns a disposer plus a promise that settles when `lastStepId`
// reports done (or the backstop fires) — nothing to await when no step is watched.
function watchWorktreeSteps(
  paneId: string,
  progress: WorktreeProgressHandle,
  lastStepId: string | null
): { done: Promise<void>; dispose: () => void } {
  const term = panes.get(paneId)?.term
  if (!term) return { done: Promise.resolve(), dispose: () => {} }
  let settle: (() => void) | null = null
  const done = lastStepId
    ? new Promise<void>((resolve) => {
        settle = resolve
      })
    : Promise.resolve()

  const handler = term.parser.registerOscHandler(WORKTREE_STEP_OSC, (data: string) => {
    const [tag, id, event, code] = data.split(';')
    if (tag !== 'wt' || !id) return false
    if (event === 'start') progress.markStep(id, 'active')
    else if (event === 'done') progress.markStep(id, code === '0' ? 'done' : 'failed')
    if (event === 'done' && id === lastStepId) settle?.()
    return true
  })

  const timer = lastStepId ? window.setTimeout(() => settle?.(), WORKTREE_SCRIPTS_TIMEOUT_MS) : null
  return {
    done,
    dispose: () => {
      handler.dispose()
      if (timer) clearTimeout(timer)
      settle?.()
    }
  }
}

// Create a worktree by running the user's `run-create-worktree` shell function in
// a real terminal, wrapped in the configured pre/post scripts (Settings → global +
// per project). Everything is one visible command chain so git and each setup step
// are watchable; a failing script warns but never blocks the rest.
//
// This is the single implementation behind the pane menu, the sidebar's "New
// worktree" and the daily plan's "Run in worktree" — they differ only in where the
// terminal lands and what runs in it afterwards.
export async function createWorktreeInTerminal(
  opts: CreateWorktreeOptions
): Promise<CreateWorktreeOutcome> {
  const repoRoot = norm(opts.repoRoot)
  const branch = opts.branch.trim()
  const base = opts.base.trim() || 'main'
  const worktreePath = worktreePathFor(repoRoot, branch)
  const title = opts.title || branch
  const promptArg = opts.claudePromptFile
    ? `"$(/bin/cat ${shQuote(opts.claudePromptFile)})"`
    : opts.claudePrompt && shQuote(opts.claudePrompt)
  const trailing = promptArg
    ? `claude${claudeLaunchFlags({ isPlanMode: opts.isPlanMode, model: opts.model, effort: opts.effort })} ${promptArg}`
    : opts.trailing

  // The overlay lists the configured scripts as their own rows, so the user sees
  // WHICH setup step is running — each one reports its start/exit from the shell.
  const pre = collectWorktreeScripts(settings.worktreeScripts, opts.project?.worktreeScripts, 'pre')
  const post = collectWorktreeScripts(settings.worktreeScripts, opts.project?.worktreeScripts, 'post')
  // A background run must not put its overlay over whatever the user is doing now.
  const progress = opts.isBackground?.()
    ? SILENT_PROGRESS
    : showWorktreeProgress(`Creating worktree ${branch}`, worktreeCreateSteps(pre, post))
  progress.setStep('looking')
  const listing = await gitService.listWorktrees(repoRoot)
  // Match on the BRANCH as well as the path: git reports canonical paths (on
  // macOS /var/… resolves to /private/var/…), so a path-only comparison can miss
  // a worktree that is very much there and make the creation fail as "already
  // exists". git's own path is then the one to `cd` into.
  const existing = (listing?.worktrees ?? []).find(
    (w) => w.branch === branch || norm(w.path) === worktreePath
  )
  const existed = !!existing
  if (existed && opts.isNewOnly) {
    progress.close()
    return { worktreePath, nodeId: null, paneId: null, tabId: null, existed }
  }
  const targetPath = existing ? norm(existing.path) : worktreePath
  // An existing worktree is entered, not rebuilt — the setup scripts belong to a
  // FRESH worktree, so re-running them (a full re-index, a dependency install)
  // would be wrong here.
  const existingNode = existing ? findWorktreeNodeByPath(targetPath) : null
  const command = existed
    ? buildExistingWorktreeCommand(targetPath, trailing)
    : buildWorktreeCommand({
        repoRoot,
        worktreePath,
        branch,
        base,
        global: settings.worktreeScripts,
        project: opts.project?.worktreeScripts,
        trailing,
        report: true
      })

  // No setStep here: from this point every step announces itself from the shell,
  // so nudging the cursor forward would mark scripts done before they have run.
  let paneId: string | null = null
  let tabId: string | null = null
  if (opts.placement === 'split') {
    const newPaneId = await createPane(repoRoot)
    if (!placeSplit(newPaneId, 'row')) {
      progress.close()
      return { worktreePath: targetPath, nodeId: existingNode?.id ?? null, paneId: null, tabId: null, existed }
    }
    paneId = newPaneId
    focusActivePane()
    const line = withClaudeSessionId(command, newPaneId)
    setTimeout(() => terminalService.input(newPaneId, line + '\r'), 350)
  } else {
    // An existing worktree already has its node, so open the terminal there
    // directly; a fresh one starts in the repo root and is moved once it appears.
    const parentId = existingNode?.id ?? opts.parentFolderId ?? null
    const created = await createTab(parentId, {
      title,
      titleLocked: opts.titleLocked,
      command: existingNode ? trailing : command,
      claude: opts.claude || !!promptArg,
      cwd: existingNode ? targetPath : repoRoot,
      dailyTaskId: opts.dailyTaskId,
      paneStableId: opts.paneStableId,
      isBackground: opts.isBackground,
      onOpened: opts.onOpened
    })
    paneId = created.paneId
    tabId = created.tab.id
  }
  opts.onTerminalOpened?.()

  if (existed) {
    progress.close()
    return { worktreePath: targetPath, nodeId: existingNode?.id ?? null, paneId, tabId, existed }
  }

  // Follow the chain's own step markers: each script flips its row to running and
  // then to done/failed. The overlay stays up until the last one reports back.
  const lastStep = post.length ? scriptStepId('post', post[post.length - 1]) : null
  const watch = watchWorktreeSteps(paneId, progress, lastStep)

  // Wait for git to report the worktree so the sidebar node exists; the post
  // scripts keep running in the terminal meanwhile.
  progress.setStep('materializing')
  const node = await waitForWorktreeNode(worktreePath, branch, opts.project)
  if (!node) {
    watch.dispose()
    progress.close()
    pushNotification(
      '',
      'Worktree not listed yet',
      'worktree',
      `${branch} did not appear in git's worktree list — see the terminal for what happened.`
    )
    return { worktreePath, nodeId: null, paneId, tabId, existed }
  }
  progress.markStep('materializing', 'done')
  opts.onWorktreeNode?.(node)
  if (tabId) moveTabUnder(tabId, node.id)
  if (paneId) {
    const p = panes.get(paneId)
    // git's own path for the worktree — the chain `cd`s there, so keep the pane
    // (and its restore) pointed at the same place.
    if (p) p.cwd = node.worktreePath
  }
  persistence.save()
  // The node is live from here on; the overlay only lingers for the post scripts.
  await watch.done
  watch.dispose()
  progress.close()
  return { worktreePath: node.worktreePath, nodeId: node.id, paneId, tabId, existed }
}

// Poll `git worktree list` (via reconcile) until the new worktree materializes as
// a sidebar node, or the wait times out. The branch is the reliable key — the
// predicted path can differ from git's canonical one (symlinked temp dirs, a
// worktree the user placed elsewhere) — with the path as the fallback for a repo
// that has no project node.
async function waitForWorktreeNode(
  worktreePath: string,
  branch: string,
  project: ProjectNode | null
): Promise<WorktreeNode | null> {
  const deadline = Date.now() + WORKTREE_MATERIALIZE_TIMEOUT_MS
  for (;;) {
    await reconcileWorktrees()
    const node =
      (project ? worktreeNodeForBranch(project, branch) : null) ?? findWorktreeNodeByPath(worktreePath)
    if (node) return node
    if (Date.now() >= deadline) return null
    await new Promise((resolve) => setTimeout(resolve, WORKTREE_MATERIALIZE_POLL_MS))
  }
}

// Re-parent a tab under the worktree node that now owns it (the terminal was
// opened before the node existed).
function moveTabUnder(tabId: string, targetFolderId: string): void {
  const found = findById(state.tree, tabId)
  const target = folderNodeById(targetFolderId)
  if (!found || !target) return
  const idx = found.parent.indexOf(found.node)
  if (idx < 0) return
  found.parent.splice(idx, 1)
  target.children.push(found.node)
  target.collapsed = false
  requestSidebar()
}

// Pane menu → "Create worktree": asks for a name + base, then runs the shared
// creation chain in a split terminal beside this pane.
export async function createWorktreeFromPane(paneId: string): Promise<void> {
  const cwd = panes.get(paneId)?.cwd ?? undefined
  const form = await promptForm({
    title: 'Create worktree',
    fields: [
      { key: 'name', label: 'Name', placeholder: 'feature-x' },
      { key: 'base', label: 'Base branch', value: 'main' }
    ],
    confirmText: 'Create'
  })
  if (!form) return
  const branch = form.name.trim()
  if (!branch) return

  // The pane may sit anywhere inside the repo; the worktree path is derived from
  // the repo root, so resolve it before building the command.
  const listing = await gitService.listWorktrees(cwd)
  const repoRoot = listing?.root
  if (!repoRoot) {
    await promptConfirm({
      title: 'Not a git repository',
      message: 'This terminal is not inside a git repository.',
      confirmText: 'OK'
    })
    return
  }

  // make the source pane active so the split lands next to it
  state.activePaneId = paneId
  const owner = findTabByPane(state.tree, paneId)
  if (owner) {
    activatePageOfPane(owner, paneId)
    state.activeTabId = owner.id
  }

  await createWorktreeInTerminal({
    project: findProjectByPath(state.tree, repoRoot),
    repoRoot,
    branch,
    base: form.base || 'main',
    placement: 'split'
  })
}

// Git quick-actions from the pane ⋯ menu. Each runs in a fresh split beside the
// source pane (same cwd) so the original terminal/process is left untouched.
export async function gitActionFromPane(paneId: string, action: GitAction): Promise<void> {
  if (!panes.has(paneId)) return
  let command: string
  if (action === 'pull') {
    command = 'git pull'
  } else if (action === 'branchPr') {
    const form = await promptForm({
      title: 'New branch & PR',
      fields: [
        { key: 'branch', label: 'New branch name', placeholder: 'feat/empty-state' },
        { key: 'message', label: 'Commit message', placeholder: 'feat: handle empty state' }
      ],
      confirmText: 'Create branch + PR'
    })
    if (!form) return
    const branch = form.branch.trim()
    const message = form.message.trim()
    if (!branch || !message) return
    // If not already on main, offer to branch off a freshly pulled main.
    const cur = panes.get(paneId)?.branch
    let prefix = ''
    if (cur && cur !== 'main') {
      const fromMain = await promptConfirm({
        title: 'Branch off main?',
        message: `Currently on "${cur}". Switch to main and fetch + pull before creating "${branch}"?`,
        confirmText: 'Yes, from main'
      })
      if (fromMain) prefix = 'git checkout main && git fetch && git pull && '
    }
    command =
      `${prefix}git checkout -b ${shellQuote(branch)} && git add -A && ` +
      `git commit -m ${shellQuote(message)} && git push -u origin HEAD && gh pr create --fill`
  } else if (action === 'stash') {
    const name = await promptText({
      title: 'Stash changes',
      label: 'Stash name (optional)',
      placeholder: 'e.g. wip: refactor auth',
      confirmText: 'Stash'
    })
    if (name === null) return // cancelled
    const trimmed = name.trim()
    command = trimmed ? `git stash push -m ${shellQuote(trimmed)}` : 'git stash push'
  } else {
    const msg = await promptText({
      title: action === 'commitPushPr' ? 'Commit, push & create PR' : 'Commit & push',
      label: 'Commit message',
      placeholder: 'e.g. fix: handle empty state',
      confirmText: action === 'commitPushPr' ? 'Commit + push + PR' : 'Commit + push'
    })
    if (!msg) return
    const commit = `git add -A && git commit -m ${shellQuote(msg)} && git push -u origin HEAD`
    // --fill reuses the commit subject/body for the PR; gh must be authenticated.
    command = action === 'commitPushPr' ? `${commit} && gh pr create --fill` : commit
  }

  // Run in the pane's OWN terminal (no new split): focus it and type the command.
  selectPane(paneId)
  terminalService.input(paneId, command + '\r')
}

export function cyclePane(dir: number): void {
  const tab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
  if (!tab) return
  const list = panesInLayout(activeRoot(tab))
  if (!list.length) return
  const idx = state.activePaneId ? list.indexOf(state.activePaneId) : -1
  selectPane(list[(idx + dir + list.length) % list.length])
}

// ---- Node editing (rename / color / pin / collapse) ----

export function setNodeName(id: string, name: string): void {
  const r = findById(state.tree, id)
  if (!r) return
  const v = name.trim()
  if (!v) return
  if (r.node.kind === 'tab') {
    r.node.title = v
    r.node.titleLocked = true
  } else {
    r.node.name = v
  }
  requestSidebar()
  persistence.save()
}

export function autoNameTab(tabId: string): void {
  const tab = findTab(state.tree, tabId)
  if (!tab) return
  tab.titleLocked = false
  const p = panes.get(firstPaneOf(tab.pages[0].root) ?? '')
  if (p?.title) tab.title = p.title
  requestSidebar()
  persistence.save()
}

export function setNodeColor(id: string, color: string | null): void {
  const r = findById(state.tree, id)
  if (!r) return
  r.node.color = color
  requestSidebar()
  persistence.save()
}

export function togglePin(id: string): void {
  const r = findById(state.tree, id)
  if (!r) return
  togglePinOn(r.node, Date.now())
  requestSidebar()
  persistence.save()
}

// Hand-set (or clear, with null) a tab's work status — no ticket needed.
export function setTabWorkStatus(tabId: string, status: TabWorkStatus | null): void {
  const tab = findTab(state.tree, tabId)
  if (!tab) return
  if (status) tab.markedStatus = status
  else delete tab.markedStatus
  requestSidebar()
  persistence.save()
}

// The "Change status" menu pick: sets the status, then runs the target status's action.
// Clear and re-picking the current status run nothing. Brand-new tabs use
// setTabWorkStatus directly, so no action runs for them.
export function changeTabWorkStatus(tabId: string, status: TabWorkStatus | null): void {
  const tab = findTab(state.tree, tabId)
  if (!tab) return
  const previous = tab.markedStatus
  setTabWorkStatus(tabId, status)
  if (status === null || status === previous) return
  const action = workStatusActionFor(resolveWorkStatuses(settings.workStatuses), status)
  if (!action) return
  console.info('[work-status] action', { tabId, status, action })
  runWorkStatusAction(tabId, action)
}

// Runs one status action on a tab without a prompt: unload a loaded terminal, close
// (archive) it, or open a dormant one and select it. Each is a no-op when it does not apply.
export function runWorkStatusAction(tabId: string, action: WorkStatusAction): void {
  const tab = findTab(state.tree, tabId)
  if (!tab) return
  if (action === 'unload') {
    if (isLoadedTab(tab)) unloadTabNow(tab)
  } else if (action === 'close') {
    // An archived tab is already closed; re-archiving would dormantize its placeholder layout.
    if (tab.status !== 'archived') closeTab(tabId)
  } else if (activePage(tab).unloaded && tab.status !== 'archived') {
    paneActions.reactivateTab(tabId)
  }
}

export function toggleCollapse(folderId: string): void {
  const r = findById(state.tree, folderId)
  if (r && isContainer(r.node)) {
    r.node.collapsed = !r.node.collapsed
    requestSidebar()
    persistence.save()
  }
}

// Recursively expand (collapsed=false) or collapse (collapsed=true) every
// container (folder or project) in the sidebar tree. Backs the expand/
// collapse-all toolbar button.
export function setAllFoldersCollapsed(collapsed: boolean): void {
  const walk = (nodes: SidebarNode[]): void => {
    for (const node of nodes) {
      if (isContainer(node)) {
        node.collapsed = collapsed
        walk(node.children)
      }
    }
  }
  walk(state.tree)
  requestSidebar()
  persistence.save()
}

// True when at least one container in the tree is currently expanded.
export function anyFolderExpanded(): boolean {
  const walk = (nodes: SidebarNode[]): boolean => {
    for (const node of nodes) {
      if (isContainer(node)) {
        if (!node.collapsed) return true
        if (walk(node.children)) return true
      }
    }
    return false
  }
  return walk(state.tree)
}

// Expand/collapse a terminal row's detail line (collapsed = title only, thin).
export function toggleTabDetails(tabId: string): void {
  const r = findById(state.tree, tabId)
  if (r && r.node.kind === 'tab') {
    r.node.detailsOpen = !r.node.detailsOpen
    requestSidebar()
    persistence.save()
  }
}

// ---- Drag & drop move ----

// Keeps a node dropped before or after `target` next to it, in every section.
function orderBeside(node: SidebarNode, target: SidebarNode, mode: 'before' | 'after'): void {
  const others = flattenNodes(state.tree).filter((n) => n !== node)
  const position = dropPosition(others, target, mode)
  if (!position) return
  node.orderAt = position.orderAt
  for (const shift of position.shifted) shift.node.orderAt = shift.orderAt
}

export function moveNode(dragId: string, targetId: string | null, mode: DropMode): void {
  const src = findById(state.tree, dragId)
  if (!src) return

  // Resolve destination list + index
  let destList: SidebarNode[]
  let destIndex: number

  if (targetId === null) {
    destList = state.tree
    destIndex = state.tree.length
    delete src.node.orderAt
  } else {
    if (targetId === dragId) return
    const tgt = findById(state.tree, targetId)
    if (!tgt) return
    // can't drop a folder into its own subtree
    if (isContainer(src.node) && isDescendant(src.node, targetId)) return

    if (mode === 'into') {
      if (!isContainer(tgt.node)) return
      if (!depthOk(src.node, tgt.node.id)) {
        flash(`Max folder depth is ${MAX_FOLDER_DEPTH}`)
        return
      }
      tgt.node.collapsed = false // reveal where the item landed
      destList = tgt.node.children
      destIndex = tgt.node.children.length
      delete src.node.orderAt
    } else {
      // parent of the target = the list it lives in
      const parentFolderDepth = parentDepthOfList(tgt.parent)
      if (src.node.kind === 'folder' && parentFolderDepth + subtreeFolderDepth(src.node) > MAX_FOLDER_DEPTH) {
        flash(`Max folder depth is ${MAX_FOLDER_DEPTH}`)
        return
      }
      destList = tgt.parent
      destIndex = tgt.index + (mode === 'after' ? 1 : 0)
      orderBeside(src.node, tgt.node, mode)
    }
  }

  // Remove from old location (adjust index if same list, earlier position)
  const fresh = findById(state.tree, dragId)
  if (!fresh) return
  if (fresh.parent === destList && fresh.index < destIndex) destIndex--
  fresh.parent.splice(fresh.index, 1)
  destList.splice(destIndex, 0, fresh.node)

  requestSidebar()
  persistence.save()
}

// depth check for dropping `node` INTO folder with id
function depthOk(node: SidebarNode, folderId: string): boolean {
  const base = depthOfFolder(state.tree, folderId) // 1-based
  if (node.kind === 'tab') return base + 1 <= MAX_FOLDER_DEPTH + 1 // tabs always fine
  return base + subtreeFolderDepth(node) <= MAX_FOLDER_DEPTH
}

// folder depth of the folder that owns `list` (0 if list is the root)
function parentDepthOfList(list: SidebarNode[]): number {
  if (list === state.tree) return 0
  const owner = allFolders(state.tree).find((f) => f.children === list)
  return owner ? depthOfFolder(state.tree, owner.id) : 0
}

function allFolders(tree: SidebarNode[], acc: FolderNode[] = []): FolderNode[] {
  for (const n of tree) {
    if (n.kind === 'folder') {
      acc.push(n)
      allFolders(n.children, acc)
    }
  }
  return acc
}

export type { GitAction, DropMode } from './commands.types'
export { settings }

// ---- tiny transient toast ----
let flashTimer: number | null = null
export function flash(msg: string): void {
  let el = document.getElementById('toast')
  if (!el) {
    el = createToastEl()
    document.body.appendChild(el)
  }
  el.textContent = msg
  el.classList.add('show')
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = window.setTimeout(() => el?.classList.remove('show'), 1800)
}
