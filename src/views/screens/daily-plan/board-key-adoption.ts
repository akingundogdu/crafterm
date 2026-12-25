import type { DailyPlanTask } from '@views/types/types'
import type { PmTicketLink } from '@services/pm-ticket/pm-ticket.types'
import { state, panes, requestSidebar } from '@views/state/state'
import { persistence } from '@repositories/persistence.service'
import { dailyTaskRepo } from '@repositories'
import { findProjectById } from '@views/catalog/catalog'
import { findTabByPane } from '@views/tree/tree'
import { worktreeNodeForBranch } from '@services/worktrees'
import { refreshPaneDailyTask } from '@views/pane/pane'
import { taskById, worktreeBranchForTask } from './daily-plan.store'
import { triggerActiveDailyRerender } from './daily-plan.entry'

// A task whose Claude session creates its own PM ticket starts under a locally counted
// key. Claude renames the worktree's branch to the board key and then links the terminal
// to the ticket; the first link of such a terminal is the moment the task takes over the
// board key. Terminals that are not registered here keep their task's key: a ticket linked
// by hand does not rename the branch, and the task is matched to its worktree by that name.
const awaiting = new Map<string, string>() // pane stable id -> task id

export function awaitBoardKey(paneStableId: string, taskId: string): void {
  awaiting.set(paneStableId, taskId)
}

export function stopAwaitingBoardKey(paneStableId: string): void {
  awaiting.delete(paneStableId)
}

// A pane's ticket link changed. Another task may already hold the same key: two terminals
// can work on one ticket.
export function adoptBoardKey(paneStableId: string, link: PmTicketLink | null): void {
  if (!link) return
  const taskId = awaiting.get(paneStableId)
  if (!taskId) return
  awaiting.delete(paneStableId)
  const task = taskById(taskId)
  if (!task) return

  const oldBranch = task.issueKey ? worktreeBranchForTask(task, task.issueKey) : null
  task.localKey = task.issueKey
  task.issueKey = link.key
  task.isBoardKey = true
  task.updatedAt = Date.now()
  dailyTaskRepo.upsert(task)

  if (oldBranch) followRenamedBranch(task, paneStableId, oldBranch, worktreeBranchForTask(task, link.key))
  for (const pane of panes.values()) {
    if (pane.stableId === paneStableId) refreshPaneDailyTask(pane.id)
  }
  triggerActiveDailyRerender()
  requestSidebar()
  persistence.save()
}

// Titles that still read as the old branch take the new name; one the user changed stays.
// The worktree node keeps the branch it was created with, and the "delete worktree on
// done" prompt finds it by that field, so it follows too.
function followRenamedBranch(
  task: DailyPlanTask,
  paneStableId: string,
  oldBranch: string,
  newBranch: string
): void {
  const project = task.projectId ? findProjectById(state.tree, task.projectId) : null
  const worktree = project ? worktreeNodeForBranch(project, oldBranch) : null
  if (worktree) worktree.branch = newBranch

  for (const pane of panes.values()) {
    if (pane.stableId !== paneStableId) continue
    const tab = findTabByPane(state.tree, pane.id)
    if (tab?.title === oldBranch) tab.title = newBranch
    if (pane.title === oldBranch) {
      pane.title = newBranch
      pane.htitle.textContent = newBranch
    }
  }
}
