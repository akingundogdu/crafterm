import '@views/screens/daily-plan/daily-plan.css'
import { UITexts } from '@texts'
import type { DailyPlanTask, DailyPlanStatus } from '@views/types/types'
import type { DailyRange } from '@views/screens/daily-plan/daily-plan.types'
import { state } from '@views/state/spine'
import { dailyTaskRepo } from '@repositories'
import { promptConfirm } from '@views/components/dialog/confirm'
import { findProjectById } from '@views/catalog/catalog'
import { openClaudeWithPrompt, createWorktreeInTerminal } from '@views/commands/commands'
import type { TabLaunch } from '@views/commands/commands.types'
import type { ClaudeEffort, ClaudeModel } from '@views/lib/claude-launch'
import { createOverlay } from '@views/components/overlay/overlay'
import {
  todayKey,
  tasksFor,
  assignIssueKey,
  worktreeBranchForTask,
  rangeStartKey
} from '@views/screens/daily-plan/daily-plan.store'
import { openTaskForm } from './components/task-form.open'
import { openTagFilterPopover as buildTagFilterPopover } from './components/tag-filter-popover'
import { renderDailyCompactView } from './components/daily-compact'
import compactStore from './components/daily-compact.store'
import DailyPlanModal from './components/daily-plan-modal'
import store from './daily-plan.store'

// Modal + compact + terminal entries for the Daily Plan, migrated out of the
// legacy @ui daily-plan.tsx. The gea board (daily-plan.tsx) is the reactive
// columns view; this module owns the orchestration around it — the create/edit
// form, the wide-board overlay, the compact (Notebook) view, the tag filter, and
// the run-in-terminal flow — plus the board-shared module state they read. The
// pane-assignment helpers stay in @ui (they touch the pane Maps / pane menu).
// Self-contained — no @ui (§2.7).

// The compact view's status / search / range now live in the reactive compact
// store (source of truth, read directly in the view's template); these getters
// delegate to it so external readers (Cmd+N) stay in sync.
// Board project filter (todo4): null = all projects, else only this project's tasks.
let projectFilter: string | null = null

// Active tag filter (tag ids). Empty = no filter. A task matches when it carries
// ANY of the selected tags (OR semantics). Shared with the gea board store + the
// legacy compact view via this module-level Set.
export const tagFilter = new Set<string>()

function matchesTagFilter(task: DailyPlanTask): boolean {
  if (!tagFilter.size) return true
  return task.tagIds.some((id) => tagFilter.has(id))
}

// Tasks shown for the current compact scope. Day-based YMD keys compare
// lexicographically, so string range checks are correct.
function tasksForScope(): DailyPlanTask[] {
  const inScope =
    compactStore.range === 'all'
      ? dailyTaskRepo.getAll()
      : compactStore.range === 'day'
        ? tasksFor(selectedDate)
        : (() => {
            const today = todayKey()
            const start = rangeStartKey(compactStore.range)
            return dailyTaskRepo.getAll().filter((t) => t.date >= start && t.date <= today)
          })()
  return inScope.filter(matchesTagFilter).filter((t) => !projectFilter || t.projectId === projectFilter)
}

// Open the create/edit task form, wiring the board's live selected date + the
// terminal-launch action into the form. Keeps the historic (existing, onSaved,
// defaultStatus) signature so every call site is unchanged.
export function showTaskForm(
  existing: DailyPlanTask | null,
  onSaved: () => void,
  defaultStatus: DailyPlanStatus = 'todo'
): void {
  openTaskForm({
    existing,
    onSaved,
    defaultStatus,
    getSelectedDate: () => selectedDate,
    openTaskInTerminal: (task, onChange, useWorktree) => void openTaskInTerminal(task, onChange, useWorktree)
  })
}

// How a task's Claude session is launched. See openTaskInTerminal.
export interface TaskLaunch extends TabLaunch {
  base?: string
  isPlanMode?: boolean
  promptPreamble?: string
  model?: ClaudeModel | null
  effort?: ClaudeEffort | null
  isUltrathink?: boolean
  shouldOmitKey?: boolean
}

// Open a Claude terminal in the task's project, seeded with title + description and
// titled by the issue key. Warns (and aborts) when no project / prefix is set.
// `promptPreamble` (optional) is put in front of the seeded prompt only; the task
// itself never carries it. `model` / `effort` (optional, null or absent = Claude's
// default) become the session's `--model` / `--effort` flags. `isUltrathink` (default
// on) controls the "ultrathink " prefix. `shouldOmitKey` (default off) seeds the title
// without the issue key in front of it. The TabLaunch options reach the new
// tab unchanged. Resolves to the id of the tab that was opened, or null when nothing was
// opened.
export async function openTaskInTerminal(
  task: DailyPlanTask,
  onChange: () => void,
  useWorktree = false,
  opts: TaskLaunch = {}
): Promise<string | null> {
  const project = task.projectId ? findProjectById(state.tree, task.projectId) : null
  if (!project) {
    await promptConfirm({
      title: UITexts.DailyPlan.noProject.title,
      message: UITexts.DailyPlan.noProject.message,
      confirmText: UITexts.DailyPlan.ok
    })
    return null
  }
  const key = assignIssueKey(task)
  if (!key) {
    await promptConfirm({
      title: UITexts.DailyPlan.noIssueKey.title,
      message: UITexts.DailyPlan.noIssueKey.message(project.name),
      confirmText: UITexts.DailyPlan.ok
    })
    return null
  }
  const desc = task.description?.trim()
  // "ultrathink " prefix so the Claude session reasons deeply (todo12). On by default;
  // the composer turns it off unless the user asks for it.
  const isUltrathink = opts.isUltrathink ?? true
  const heading = opts.shouldOmitKey ? task.title : `${key} ${task.title}`
  const body = `${isUltrathink ? 'ultrathink ' : ''}${heading}${desc ? `\n\n${desc}` : ''}`
  const prompt = opts.promptPreamble ? `${opts.promptPreamble}\n\n${body}` : body
  const { paneStableId, isBackground, onOpened } = opts
  let parentId: string | null = project.id
  let cwd = project.path

  if (useWorktree) {
    // Create (or reuse) a worktree whose branch == the issue key (optionally with
    // the task's slug suffix), and run there (todo6). One terminal does the whole
    // thing — the setup scripts and then Claude — and ends up nested under the
    // worktree node once git reports it. The terminal carries the SAME name as the
    // worktree (the branch, KEY[-slug]) so the sidebar reads as one unit; Claude's
    // /rename can retitle it later. Auto-assigned to this task (todo50).
    const branch = worktreeBranchForTask(task, key)
    const outcome = await createWorktreeInTerminal({
      project,
      repoRoot: project.path,
      branch,
      base: opts.base ?? 'main',
      placement: 'tab',
      parentFolderId: project.id,
      title: branch,
      titleLocked: true,
      claudePrompt: prompt,
      isPlanMode: opts.isPlanMode,
      model: opts.model,
      effort: opts.effort,
      dailyTaskId: task.id,
      paneStableId,
      isBackground,
      onOpened,
      // The session is live as soon as the terminal is up; don't make the ticket
      // wait out git + the setup scripts to move to In Progress.
      onTerminalOpened: () => startWork(task, onChange)
    })
    return outcome.tabId
  }

  startWork(task, onChange)
  return openClaudeWithPrompt(parentId, cwd, prompt, task.title, task.id, opts.isPlanMode, {
    model: opts.model,
    effort: opts.effort,
    paneStableId,
    isBackground,
    onOpened
  })
}

// Work is actually starting: move the ticket to In Progress (unless already done).
function startWork(task: DailyPlanTask, onChange: () => void): void {
  if (task.status !== 'wip' && task.status !== 'done') {
    task.status = 'wip'
    task.updatedAt = Date.now()
    dailyTaskRepo.upsert(task)
  }
  onChange()
}

// ---- Main entry --------------------------------------------------------

let selectedDate = todayKey()

export function showDailyPlanModal(initialDate?: string, focusTaskId?: string): void {
  store.setSelectedDate(initialDate ?? todayKey())
  store.reload()

  const { overlay, mount, close, onClose } = createOverlay()

  const onKey = (e: KeyboardEvent): void => {
    // Defer to a child form modal or an open tag-filter popover (they handle Esc).
    if (document.querySelector('.daily-plan-form-overlay') || document.querySelector('.daily-tagfilter-pop')) return
    e.stopPropagation()
    if (e.key === 'Escape') {
      close()
    } else if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      showTaskForm(null, () => store.reload())
    }
  }
  onClose(() => document.removeEventListener('keydown', onKey, true))
  document.addEventListener('keydown', onKey, true)

  // Mount the gea modal shell (inline close button + reactive board) into the overlay.
  new DailyPlanModal({ close }).render(overlay)

  mount()

  // Deep-link: open the edit form for a specific task (e.g. from a reminder card).
  if (focusTaskId) {
    const task = dailyTaskRepo.getAll().find((t) => t.id === focusTaskId)
    if (task) showTaskForm(task, () => store.reload())
  }
}

// Last in-place re-render of the docked daily panel (right panel or Notebook
// sub-tab). Lets the global Cmd+N shortcut open the task form and refresh the board
// even though it has no direct handle to the panel's render closure.
let activeDailyRerender: (() => void) | null = null

export function renderDailyCompact(host: HTMLElement): void {
  renderDailyCompactView(host, {
    getSelectedRange: () => compactStore.range,
    setSelectedRange: (range) => compactStore.setRange(range),
    getCompactStatus: () => compactStore.status,
    setCompactStatus: (status) => compactStore.setStatus(status),
    getCompactSearch: () => compactStore.search,
    setCompactSearch: (search) => compactStore.setSearch(search),
    setActiveDailyRerender: (render) => {
      activeDailyRerender = render
    },
    getSelectedDate: () => selectedDate,
    tasksForScope,
    showDailyPlanModal,
    showTaskForm,
    openTaskInTerminal: (t, onChange, useWorktree) => void openTaskInTerminal(t, onChange, useWorktree)
  })
}

// Refresh the docked daily view (if mounted) — used by the @ui pane-assignment
// helpers that mutate a bound task's status outside the board.
export function triggerActiveDailyRerender(): void {
  activeDailyRerender?.()
}

// Current compact status — used by the @ui Cmd+N entry (openNewDailyTask) so a new
// task lands in the column the compact view is showing.
export function getCompactStatus(): DailyPlanStatus {
  return compactStore.status
}

// Open the tag-filter popover anchored under its button, wiring the active tag
// filter + board re-render into the extracted component.
export function openTagFilterPopover(anchor: HTMLElement, rerender: () => void): void {
  buildTagFilterPopover({ anchor, tagFilter, rerender })
}
