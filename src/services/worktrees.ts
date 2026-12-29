// Generic worktree-as-tree-node manager. For any project with `supportWorktree`
// (or `iosApp`), this reconciles the project's git worktrees into real sidebar
// folder nodes — an auto "worktrees" container holding one folder per worktree —
// so terminals open *inside* the right worktree and persist like any other.
//
// Only nodes carrying the auto markers (`worktreeContainer` / `worktreePath`) are
// ever created or removed here; the user's own folders/tabs are never touched.

import { MAX_FOLDER_DEPTH } from '@views/types/types'
import type { ProjectNode, FolderNode, SidebarNode, WorktreeNode } from '@views/types/types'
import {
  state,
  settings,
  requestSidebar,
  uid,
  pushNotification,
  paneActions
} from '@views/state/state'
import { persistence } from '@repositories/persistence.service'
import { makeFolder, allTabs, projectOf } from '@views/tree/tree'
import { nextCreatedAt } from '@views/tree/date-order'
import {
  SLACK_FOLDER_NAME,
  findSlackFolder,
  folderLevel,
  isInSlackFolder,
  markedWorktrees,
  takeWorktrees,
  worktreesIn
} from '@views/tree/slack-folder'
import { flattenProjects } from '@views/catalog/catalog'
import { archiveTab, createWorktreeInTerminal } from '@views/commands/commands'
import { runHiddenAndWait, removeProcess } from './bgproc'
import { promptForm } from '@views/components/dialog/prompt-form'
import { promptConfirm } from '@views/components/dialog/confirm'
import { gitService, appService, soundService, terminalService } from '@services'
import { norm, baseName, shq } from './domain/worktree-path'
import type { WorktreeState } from './git/git.types'
import { showWorktreeProgress } from '@views/components/worktree-progress/worktree-progress'
import { REMOVE_STEPS } from '@views/components/worktree-progress/worktree-progress.store'

const RECONCILE_INTERVAL_MS = 20_000
let started = false

export function isWorktreeFolder(n: SidebarNode): n is WorktreeNode {
  return n.kind === 'worktree'
}
export function isWorktreeContainer(n: SidebarNode): n is FolderNode {
  return n.kind === 'folder' && !!n.worktreeContainer
}
export function worktreeProjectOf(node: SidebarNode): ProjectNode | null {
  if (node.kind !== 'worktree') return projectOf(state.tree, node.id)
  const id = node.slackProjectId
  if (id) return flattenProjects(state.tree).find((p) => p.id === id) ?? null
  // Without a mark in a Slack folder it was put there by hand, maybe from another project. Git
  // commands must not run in a repository that is only guessed.
  return isInSlackFolder(state.tree, node.id) ? null : projectOf(state.tree, node.id)
}

const isOfOtherProject = (node: WorktreeNode, p: ProjectNode): boolean =>
  !!node.slackProjectId && node.slackProjectId !== p.id

function worktreeProjects(): ProjectNode[] {
  return flattenProjects(state.tree).filter((p) => (p.supportWorktree || p.iosApp) && p.path)
}

function findContainer(p: ProjectNode): FolderNode | undefined {
  return p.children.find((n): n is FolderNode => n.kind === 'folder' && !!n.worktreeContainer)
}

function addContainer(p: ProjectNode): FolderNode {
  const container = makeFolder(uid('f'), 'worktrees')
  container.worktreeContainer = true
  p.children.push(container)
  return container
}

// The worktree nodes that mirror the project's git worktrees: those in the container, and the
// ones of the sessions from Slack by their mark. One that the user put into the Slack folder gets
// the mark when git lists its path for this project; any other is left as it is.
function managedWorktrees(p: ProjectNode, container: FolderNode, livePaths: Set<string>): WorktreeNode[] {
  const slack = findSlackFolder(state.tree, p.id)
  for (const n of slack ? worktreesIn(slack) : []) {
    if (n.slackProjectId || !livePaths.has(norm(n.worktreePath))) continue
    n.slackProjectId = p.id
    persistence.save()
  }
  const own = container.children.filter(isWorktreeFolder).filter((n) => !isOfOtherProject(n, p))
  return [...own, ...markedWorktrees(state.tree, p.id).filter((n) => !own.includes(n))]
}

// Moves the worktree of a session from Slack out of the container into the project's Slack
// folder, which is made for the first one. The selection and the focus stay as they are.
// False when the worktree stays where it is.
export function moveToSlackFolder(p: ProjectNode, node: WorktreeNode): boolean {
  const container = findContainer(p)
  const at = container?.children.indexOf(node) ?? -1
  if (!container || at < 0) return false
  let folder = findSlackFolder(state.tree, p.id)
  if (!folder) {
    folder = makeFolder(uid('f'), SLACK_FOLDER_NAME)
    folder.slackProjectId = p.id
    p.children.push(folder)
  }
  // Too deep where the user moved the folder: the worktree stays with the others.
  if (folderLevel(state.tree, folder.id) >= MAX_FOLDER_DEPTH) return false
  container.children.splice(at, 1)
  node.slackProjectId = p.id
  folder.children.push(node)
  requestSidebar()
  persistence.save()
  return true
}

// The Slack folder is about to be deleted: its worktrees go back to the project's container,
// the only other place where they stay in step with git.
export function returnSlackWorktrees(folder: FolderNode): void {
  const p = flattenProjects(state.tree).find((project) => project.id === folder.slackProjectId)
  if (p) (findContainer(p) ?? addContainer(p)).children.push(...takeWorktrees(folder))
}

async function reconcileProject(p: ProjectNode): Promise<boolean> {
  let changed = false

  let container = findContainer(p)
  if (!container) {
    container = addContainer(p)
    changed = true
  }

  const listing = await gitService.listWorktrees(p.path)
  // A valid `git worktree list` always reports at least the MAIN checkout. An
  // empty/failed listing (run() caps git at 2s and returns null on timeout) must
  // NOT be read as "every worktree was removed" — that would archive every
  // worktree node + its live sessions on a single transient git hiccup. Skip the
  // pass untouched; the next tick retries.
  if (!listing || listing.root === null || listing.worktrees.length === 0) return changed
  // `git worktree list` reports the MAIN checkout as its first entry. The project
  // node already represents that checkout, so it must not also appear as a linked
  // worktree — drop it here so the container holds only real worktrees (and any
  // stale main-checkout node left from before this filter gets archived below).
  const root = norm(listing?.root ?? '')
  const entries = (listing?.worktrees ?? []).filter((w) => norm(w.path) !== root)
  const livePaths = new Set(entries.map((w) => norm(w.path)))
  const managed = managedWorktrees(p, container, livePaths)

  for (const w of entries) {
    const path = norm(w.path)
    const existing = managed.find((n) => norm(n.worktreePath) === path)
    if (!existing) {
      const branch = w.branch || baseName(path)
      const wt: WorktreeNode = {
        kind: 'worktree',
        id: uid('w'),
        name: branch.split('/').pop() || branch,
        color: null,
        collapsed: false,
        pinned: false,
        createdAt: nextCreatedAt(),
        children: [],
        branch,
        worktreePath: path,
        status: 'idle'
      }
      container.children.push(wt)
      changed = true
    } else if (existing.status === 'archived') {
      // The git worktree came back (recreated) — un-archive the node, and
      // symmetrically reactivate exactly the tabs that WE archived when it went
      // missing (archivedByWorktree). User-closed tabs (flag absent) stay archived.
      existing.status = 'idle'
      for (const tab of allTabs([existing])) {
        if (tab.status === 'archived' && tab.archivedByWorktree) {
          tab.archivedByWorktree = false
          void paneActions.reactivateTab(tab.id)
        }
      }
      changed = true
    }
  }

  // Never delete (git 1:1): a worktree node whose git worktree is gone is
  // archived, not removed — kept recoverable in the tree. The working dir is gone,
  // so any live terminals under it are dead too — archiveWorktreeNode archives
  // them along with the node (no live-terminal guard).
  for (const n of managed) {
    const gone = !livePaths.has(norm(n.worktreePath))
    if (gone && n.status !== 'archived') {
      archiveWorktreeNode(n)
      changed = true
    }
  }
  return changed
}

// Archive a worktree node (git worktree gone): archive its descendant terminal
// sessions (their cwd no longer exists), flip the node to 'archived', and clear
// the transient `archiving` flag. The node stays recoverable under "Show archived
// items".
export function archiveWorktreeNode(wt: WorktreeNode): void {
  for (const tab of allTabs([wt])) {
    if (tab.status !== 'archived') {
      archiveTab(tab)
      // Tag as worktree-archived so a later reappearance reactivates it (vs a tab
      // the user archived by hand, which must stay archived).
      tab.archivedByWorktree = true
    }
  }
  wt.status = 'archived'
  wt.archiving = false
  requestSidebar()
  persistence.save()
}

async function runReconcilePass(): Promise<void> {
  let changed = false
  for (const p of worktreeProjects()) {
    changed = (await reconcileProject(p)) || changed
  }
  if (changed) {
    requestSidebar()
    persistence.save()
  }
}

// The pass currently executing, and a single coalesced follow-up pass for callers
// that arrive while one is running.
let active: Promise<void> | null = null
let queued: Promise<void> | null = null

// Reconcile, coalescing concurrent callers. A caller that arrives mid-pass needs
// state reflecting changes (e.g. a worktree it just added) the in-flight pass may
// have started *before* — so instead of a no-op return, it awaits the current
// pass and then a guaranteed fresh one. All such waiters share that single
// follow-up so we never stack redundant passes.
export function reconcileWorktrees(): Promise<void> {
  if (!active) {
    active = runReconcilePass().finally(() => {
      active = null
    })
    return active
  }
  if (!queued) {
    queued = active.then(() => {
      queued = null
      active = runReconcilePass().finally(() => {
        active = null
      })
      return active
    })
  }
  return queued
}

// Run once on load and then on a slow interval (only mutates when the git set
// actually changed).
export function startWorktreeReconcile(): void {
  if (started) return
  started = true
  void reconcileWorktrees()
  window.setInterval(() => void reconcileWorktrees(), RECONCILE_INTERVAL_MS)
}

// Find a materialized worktree node by its absolute path.
export function findWorktreeNodeByPath(path: string): WorktreeNode | null {
  const target = norm(path)
  let hit: WorktreeNode | null = null
  const walk = (nodes: SidebarNode[]): void => {
    for (const n of nodes) {
      if (n.kind === 'worktree' && norm(n.worktreePath) === target) {
        hit = n
        return
      }
      if (n.kind === 'folder' || n.kind === 'project' || n.kind === 'worktree') walk(n.children)
      if (hit) return
    }
  }
  walk(state.tree)
  return hit
}

// Find the linked worktree (node + owning project) that contains `cwd`, or null
// when cwd is not inside any managed worktree (e.g. the main checkout). Matches
// the worktree root or any subdirectory of it. Used by the close-pane flow to
// offer deleting the worktree a terminal lives in.
export function worktreeForCwd(
  cwd: string
): { project: ProjectNode; node: WorktreeNode; path: string } | null {
  const target = norm(cwd)
  let best: WorktreeNode | null = null
  const walk = (nodes: SidebarNode[]): void => {
    for (const n of nodes) {
      if (n.kind === 'worktree' && n.status !== 'archived') {
        const root = norm(n.worktreePath)
        if (target === root || target.startsWith(root + '/')) {
          if (!best || root.length > norm(best.worktreePath).length) best = n
        }
      }
      if (n.kind === 'folder' || n.kind === 'project' || n.kind === 'worktree') walk(n.children)
    }
  }
  walk(state.tree)
  if (!best) return null
  const node: WorktreeNode = best
  const project = worktreeProjectOf(node)
  if (!project) return null
  return { project, node, path: node.worktreePath }
}

// The steps "create a worktree" runs through, in order. The caller reports them to
// the user (todomr4q102cd9) — the whole thing used to happen silently in the
// background, so a failure looked like nothing happening.
export type WorktreeStage = 'looking' | 'creating' | 'materializing'

// Find the worktree node for a branch (e.g. an issue key) within a project, for
// the "delete worktree on done?" prompt (todo7).
export function worktreeNodeForBranch(p: ProjectNode, branch: string): WorktreeNode | null {
  let hit: WorktreeNode | null = null
  const walk = (nodes: SidebarNode[]): void => {
    for (const n of nodes) {
      if (n.kind === 'worktree' && n.branch === branch && !isOfOtherProject(n, p)) {
        hit = n
        return
      }
      if (n.kind === 'folder' || n.kind === 'project' || n.kind === 'worktree') walk(n.children)
      if (hit) return
    }
  }
  walk(p.children)
  return hit
}

// Create a new worktree for a project (sidebar ⋯ → "New worktree"). Runs through
// the shared terminal flow, so the creation + the configured pre/post scripts are
// visible in a real terminal that ends up nested under the new worktree node.
export async function newWorktree(p: ProjectNode): Promise<void> {
  if (!p.path) return
  const values = await promptForm({
    title: 'New worktree',
    fields: [
      { key: 'branch', label: 'Branch / feature name', placeholder: 'feature-x' },
      { key: 'base', label: 'Base branch', value: 'main', placeholder: 'main' }
    ],
    confirmText: 'Create'
  })
  const branch = (values?.branch || '').trim()
  if (!branch) return
  await createWorktreeInTerminal({
    project: p,
    repoRoot: norm(p.path),
    branch,
    base: (values?.base || 'main').trim() || 'main',
    placement: 'tab',
    parentFolderId: p.id,
    title: branch
  })
}

// What the pre-check found, as the sentence the confirm dialog opens with. Empty
// when the worktree is clean and nothing would be lost.
function describeWorktreeLoss(state: WorktreeState): string {
  const losses: string[] = []
  if (state.changed) losses.push(`${state.changed} uncommitted ${state.changed === 1 ? 'change' : 'changes'}`)
  if (state.untracked) {
    losses.push(`${state.untracked} untracked ${state.untracked === 1 ? 'file' : 'files'}`)
  }
  if (state.ahead) {
    const commits = `${state.ahead} ${state.ahead === 1 ? 'commit' : 'commits'}`
    losses.push(state.hasUpstream ? `${commits} not pushed` : `${commits} on a branch with no upstream`)
  }
  return losses.join(', ')
}

// Remove a worktree (the branch is kept). `git worktree remove` refuses a worktree
// with uncommitted work — that used to surface as a late "remove failed"
// notification with nothing actionable in it. Now the state is checked FIRST and
// spelled out (what exactly would be lost), the whole thing runs behind the progress
// overlay, and a failure prints git's own words (todomrkkvspyax).
//
// The removal itself still runs as a hidden background shell under the worktree
// node, which shows struck-through + a spinner (`archiving`) while it runs; on
// success the node + its dead terminals are archived (hidden from the list).
export async function removeWorktree(
  p: ProjectNode,
  worktreePath: string,
  opts?: { force?: boolean; skipConfirm?: boolean }
): Promise<boolean> {
  if (!p.path) return false

  const label = `Removing worktree ${baseName(worktreePath)}`
  let progress = showWorktreeProgress(label, REMOVE_STEPS)
  progress.setStep('checking')
  const state = await gitService.worktreeState(worktreePath)
  const loss = describeWorktreeLoss(state)
  // Uncommitted work means plain `git worktree remove` refuses; --force is the only
  // way through, so ask for THAT explicitly instead of failing afterwards.
  const force = opts?.force || state.changed > 0 || state.untracked > 0

  if (!opts?.skipConfirm) {
    progress.close()
    const ok = await promptConfirm({
      title: 'Remove worktree',
      message: loss
        ? `${baseName(worktreePath)} has ${loss}. Removing it discards them — the branch itself is kept.`
        : `Remove the worktree at ${worktreePath}? Its working tree is clean; the branch is kept.`,
      confirmText: loss ? 'Discard and remove' : 'Remove'
    })
    if (!ok) return false
    progress = showWorktreeProgress(label, REMOVE_STEPS)
  }
  progress.setStep('removing')

  const wt = findWorktreeNodeByPath(worktreePath)
  if (wt) {
    wt.archiving = true
    requestSidebar()
  }
  const repo = norm(p.path)
  const { stableId, code } = await runHiddenAndWait(wt ?? p, {
    title: `removing ${baseName(worktreePath)}…`,
    command: `git worktree remove ${force ? '--force ' : ''}${shq(worktreePath)}`,
    cwd: repo,
    role: 'shell'
  })
  // git's own words, read off the hidden shell before its buffer is dropped.
  const output = code === 0 ? '' : await terminalService.procBuffer(stableId)
  removeProcess(stableId)

  if (code === 0) {
    progress.setStep('cleaning')
    if (wt) archiveWorktreeNode(wt)
    else void reconcileWorktrees()
    progress.close()
    return true
  }
  if (wt) {
    wt.archiving = false
    requestSidebar()
  }
  // Distinct error sound so a failed removal is audibly different from the
  // regular notification chime.
  if (settings.notifSound) soundService.play('Basso')
  await progress.fail((output ?? '').trim() || `git worktree remove exited with code ${code}.`)
  return false
}

// Stop managing worktrees for a project (toggle off): drop the auto container
// only when it holds no live terminals, so nothing the user has open is lost.
export function purgeWorktrees(p: ProjectNode): void {
  const container = findContainer(p)
  if (!container) return
  if (allTabs([container]).length === 0) {
    p.children = p.children.filter((n) => n !== container)
    requestSidebar()
    persistence.save()
  }
}
