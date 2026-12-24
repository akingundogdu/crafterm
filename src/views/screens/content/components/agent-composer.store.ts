import { Store } from '@geajs/core'
import type { DailyPlanTag, DailyPlanTask, ProjectNode, WorkStatus } from '@views/types/types'
import { state, settings, pushNotification } from '@views/state/spine'
import { uid } from '@views/lib/uid'
import { dailyTaskRepo, dailyTagRepo, pmTicketAttemptRepo } from '@repositories'
import type { PmTicketAttempt } from '@models/pm-ticket-attempt'
import { projectTree, findProjectById } from '@views/catalog/catalog'
import { todayKey, nextOrder, sanitizeSlug, worktreeBranchForTask } from '@views/screens/daily-plan/daily-plan.store'
import { openTaskInTerminal } from '@views/screens/daily-plan/daily-plan.entry'
import { promptConfirm } from '@views/components/dialog/confirm'
import { newTab, setTabWorkStatus } from '@views/commands/commands'
import type { OpenedTab } from '@views/commands/commands.types'
import { showSpotlight } from '@views/screens/spotlight/spotlight'
import { findWorkStatus, resolveWorkStatuses } from '@views/work-status/work-status'
import { appService, gitService, pmTicketService } from '@services'
import type { PmTicket, PmTicketFailureReason, PmTicketResult } from '@services/pm-ticket/pm-ticket.types'
import { effortsForModel, resolveEffort, type ClaudeEffort, type ClaudeModel } from '@views/lib/claude-launch'
import attachmentsStore, { withAttachmentPaths } from './composer-attachments.store'
import type { ComposerMode, SlashItem } from './agent-composer.types'

// The agent composer — the content area's start screen, shown whenever no tab is
// selected (fresh launch, every tab closed, Cmd+Shift+N). Describe a piece of work,
// pick the project, the base branch and where it runs, and Crafterm files it as a
// Daily Plan ticket and starts a Claude terminal on it: in a fresh worktree named
// after the issue key, or in the project itself. Below it sit the plain escape
// hatches (New Terminal / Open Project). An image pasted into the prompt box is
// written to a temp file and its path appended to what Claude receives (see
// composer-attachments.store). Model of the view; the view holds no logic.

export const DEFAULT_BASE = 'main'

// The composer files a Daily Plan ticket; keep its title short (a glanceable label in
// the sidebar and on the terminal tab) and carry the full prompt in the description, so
// Claude still receives everything the user typed.
export const COMPOSER_TITLE_MAX = 20

export const MODES: { val: ComposerMode; label: string }[] = [
  { val: 'local', label: 'Local' },
  { val: 'worktree', label: 'Worktree' }
]

export const COMPOSER_PLACEHOLDER = 'Describe the work — a ticket is filed and Claude picks it up'
export const COMPOSER_HINT = '⌘↵ to start · / for projects, labels and modes · ⌘V an image to attach it'
export const TITLE_PLACEHOLDER = 'Title'
export const BRANCH_PLACEHOLDER = 'Branch name'

// ---- "/" menu ---------------------------------------------------------------

// The fixed commands. Projects are appended at filter time (they come from the
// sidebar tree, which changes under us).
const SLASH_COMMANDS: SlashItem[] = [
  { id: 'plan', kind: 'plan', label: 'plan', detail: 'Plan first, build after approval' },
  { id: 'build', kind: 'build', label: 'build', detail: 'Start building right away' },
  { id: 'local', kind: 'local', label: 'local', detail: 'Run in the project itself' },
  { id: 'worktree', kind: 'worktree', label: 'worktree', detail: 'Run in a worktree for the ticket' }
]

// The "/token" being typed at the caret, if any: a "/" at the start of a word,
// followed by no whitespace up to the caret. Returns the query (without the "/")
// and the "/" index, so picking an entry can cut the token back out of the text.
export function slashQueryAt(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret)
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(before)
  if (!match) return null
  return { query: match[1], start: before.length - match[1].length - 1 }
}

// The PianoPal PM entries. The ids double as the words typed after the "/". The two create
// entries are two names for the same toggle.
export const TICKET_CREATE_ITEM = 'ticket-create'
export const PM_CREATE_ITEM = 'create-pm-ticket'
export const PM_KEY_ITEM = 'pm-ticket'
export const PM_CREATE_DETAIL = 'Open a PianoPal PM ticket before starting'
export const PM_KEY_DETAIL = 'Start from a PianoPal PM ticket'

// What the "/" menu marks as already on: the picked work status and the PM toggles.
export interface SlashPicks {
  statusId?: string | null
  isCreatePmTicket?: boolean
  isPmTicketMode?: boolean
}

// Entries matching the query (contains, case-insensitive), best match first: an
// exact name beats a prefix, a prefix beats a mid-word hit. So "/backend" puts the
// backend project at the top, ready for Enter, while "/bac" still lists it. The
// same holds for labels — "/urgent" surfaces the urgent label ready for Enter.
// `selectedLabelIds` marks the labels already on the ticket, so picking one reads
// as a toggle rather than a blind add. `picks` does the same for the work status and
// the PM toggles.
export function slashItemsFor(
  query: string,
  selectedLabelIds: string[] = [],
  picks: SlashPicks = {}
): SlashItem[] {
  const projects: SlashItem[] = projectTree(state.tree)
    .map((entry) => entry.p)
    .filter((p) => p.path)
    .map((p) => ({ id: `project:${p.id}`, kind: 'project' as const, label: p.name, detail: p.path, projectId: p.id }))

  const labels: SlashItem[] = dailyTagRepo.getAll().map((tag) => {
    const isOn = selectedLabelIds.includes(tag.id)
    return {
      id: `label:${tag.id}`,
      kind: 'label' as const,
      label: tag.name,
      detail: isOn ? 'Label — remove from the ticket' : 'Label — add to the ticket',
      labelId: tag.id,
      isOn
    }
  })

  const statuses: SlashItem[] = resolveWorkStatuses(settings.workStatuses).map((status) => ({
    id: `status:${status.id}`,
    kind: 'status' as const,
    label: status.title,
    detail: `Mark the new terminal as ${status.title}`,
    statusId: status.id,
    isOn: picks.statusId === status.id
  }))

  const pm: SlashItem[] = [
    ...[TICKET_CREATE_ITEM, PM_CREATE_ITEM].map((name) => ({
      id: name,
      kind: 'create-pm-ticket' as const,
      label: name,
      detail: PM_CREATE_DETAIL,
      isOn: !!picks.isCreatePmTicket
    })),
    { id: PM_KEY_ITEM, kind: 'pm-ticket', label: PM_KEY_ITEM, detail: PM_KEY_DETAIL, isOn: !!picks.isPmTicketMode }
  ]

  const q = query.trim().toLowerCase()
  const rank = (label: string): number => {
    const l = label.toLowerCase()
    if (l === q) return 0
    if (l.startsWith(q)) return 1
    return 2
  }
  return [...SLASH_COMMANDS, ...projects, ...labels, ...statuses, ...pm]
    .filter((item) => !q || item.label.toLowerCase().includes(q))
    .sort((a, b) => rank(a.label) - rank(b.label))
}

// Text with the "/token" cut out, plus where the caret lands afterwards.
export function textWithoutSlash(text: string, start: number, caret: number): { text: string; caret: number } {
  return { text: text.slice(0, start) + text.slice(caret), caret: start }
}

export interface PmPreambleInput {
  // The key of the ticket Crafterm just created for this work, or null.
  createdKey: string | null
  // Whether that ticket is linked to the terminal Claude is about to start in.
  isLinked: boolean
  // The key of an existing ticket the user typed; whitespace-only counts as none.
  existingKey: string
}

// The instruction block that starts the prompt Claude receives when a PianoPal PM ticket
// is involved. An existing ticket key wins over a created one. Returns '' for neither.
export function buildPmPreamble({ createdKey, isLinked, existingKey }: PmPreambleInput): string {
  const key = existingKey.trim()
  if (key) {
    return `Run "/ticket-start ${key}" first: it links the ticket to this terminal and moves it to In Progress. This work comes from PianoPal PM ticket ${key}. Before you start, read it with the pianopal-pm tools (pm_list_projects, then find it with pm_list_tasks or pm_get_task) and use its title, description and checklist as the requirements, together with the request below.`
  }
  if (createdKey && !isLinked) {
    return `This work is PianoPal PM ticket ${createdKey}. The ticket is already created, but it is not linked to this terminal. Run "/ticket-start ${createdKey}" first to link it. Use the pm-ticket skill for its status changes. Do not create another ticket.`
  }
  if (createdKey) {
    return `This work is PianoPal PM ticket ${createdKey}. The ticket is already created, In Progress and linked to this terminal. Use the pm-ticket skill for its status changes. Do not create another ticket.`
  }
  return ''
}

export const PLAN_LABEL = 'Plan'
export const BUILD_LABEL = 'Build'

export const LAPTOP_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="3" y="3.5" width="10" height="7" rx="1"/><path d="M1.5 12.5h13"/></svg>'

// ---- Escape hatches below the composer --------------------------------------

export const PICK_HINT = 'Or pick a terminal on the left.'

export const TERMINAL_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M4 6.5 6.5 8.5 4 10.5"/><path d="M8.5 10.5h3.5"/></svg>'
export const SPOTLIGHT_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>'

export function openNewTerminal(): void {
  void newTab()
}

// "Open Project" lands straight on the spotlight's Projects tab.
export function openSpotlight(): void {
  void showSpotlight('projects')
}

// The prompt text lives outside the reactive store on purpose: a store write
// re-renders the composer, and a reactive `value=` binding would make gea treat the
// textarea as controlled (§gea gotchas). The view seeds this draft — and the caret,
// which matters while a "/" menu is open mid-text — back into the textarea in
// onAfterRender, so a dropdown change never wipes what was typed.
let draft = ''
let draftCaret = 0

export function getDraft(): string {
  return draft
}

export function getDraftCaret(): number {
  return Math.min(draftCaret, draft.length)
}

export function setDraft(text: string, caret = text.length): void {
  draft = text
  draftCaret = caret
}

// Failures that ended before Claude could run, so no ticket can exist.
const NOTHING_CREATED: ReadonlySet<PmTicketFailureReason> = new Set([
  'invalid_request',
  'project_path',
  'spawn_failed',
  'command_not_found'
])

// Push the current draft (and caret) into the textarea. The box is uncontrolled and
// gea's onAfterRender is mount-only, so a re-shown composer keeps the textarea's stale
// DOM value — the view calls this on every show to resync it (empty after a submit).
export function seedDraftInto(input: HTMLTextAreaElement): void {
  input.value = getDraft()
  const caret = getDraftCaret()
  input.setSelectionRange(caret, caret)
}

// The ticket meta (title + branch slug) follows the same non-reactive draft pattern
// as the prompt: a store write per keystroke would re-render the composer and fight
// the uncontrolled inputs. The title mirrors the prompt's first COMPOSER_TITLE_MAX
// characters until the user edits it by hand (that breaks the prompt→title bond for
// good, until the next submit). The branch is ALWAYS re-derived from the title on a
// title change — a hand-typed branch survives only until the title changes again.
let titleDraft = ''
let branchDraft = ''
let isTitleTouched = false
// Whether the branch box holds what the user typed, not a slug derived from the title. A
// created ticket's own slug replaces a derived branch, never a typed one.
let isBranchTouched = false

export function getTitleDraft(): string {
  return titleDraft
}

export function getBranchDraft(): string {
  return branchDraft
}

// Slug shape for the branch box WHILE TYPING: lowercase, runs of invalid characters
// to a single dash — but a trailing dash survives (sanitizeSlug would trim it, making
// it impossible to type "fix-login" past "fix-"). Submit sanitizes the final value.
export function liveSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
}

// Prompt keystroke → title (first COMPOSER_TITLE_MAX chars) + branch, unless the
// user has taken the title over by hand.
export function syncTitleFromPrompt(text: string): void {
  if (isTitleTouched) return
  const title = text.trim().slice(0, COMPOSER_TITLE_MAX)
  if (title === titleDraft) return
  titleDraft = title
  branchDraft = sanitizeSlug(title)
  isBranchTouched = false
}

// A hand-edited title breaks the prompt→title bond and re-derives the branch — the
// branch always follows the title.
export function setTitleDraft(text: string): void {
  isTitleTouched = true
  titleDraft = text
  branchDraft = sanitizeSlug(text)
  isBranchTouched = false
}

// A hand-edited branch keeps its slug shape but does NOT break the title→branch
// bond: the next title change re-derives it. Returns the slugged value so the view
// can write it back into the input.
export function setBranchDraft(text: string): string {
  branchDraft = liveSlug(text)
  isBranchTouched = true
  return branchDraft
}

export function resetTicketMeta(): void {
  titleDraft = ''
  branchDraft = ''
  isTitleTouched = false
  isBranchTouched = false
}

// Push the meta drafts into the (uncontrolled) title + branch inputs — the meta
// counterpart of seedDraftInto, called on every show and after a prompt keystroke.
export function seedMetaInto(titleInput: HTMLInputElement, branchInput: HTMLInputElement): void {
  titleInput.value = titleDraft
  branchInput.value = branchDraft
}

// The PM ticket key is a draft like the title: kept outside the reactive store so a
// keystroke does not re-render the composer. Only the filled/empty flip is written to
// the store (hasPmTicketKey), which the create chip reads.
let pmKeyDraft = ''

export function getPmTicketKeyDraft(): string {
  return pmKeyDraft
}

export const TICKET_PROGRESS = 'Creating the ticket…'
export const TICKET_FAILED_TITLE = 'Ticket not created'
const TICKET_NO_ANSWER = 'The ticket run gave no answer.'
const TICKET_RETRY_HINT = 'Nothing was opened and your draft is kept. Press ⌘↵ to try again.'

const NOT_OPENED_HINT = 'Your draft is kept. Press ⌘↵ to try again with the same ticket.'
export const ticketNotOpenedTitle = (key: string): string => `Ticket ${key} was created, but the terminal did not open`
export const ticketReadyText = (key: string): string => `${key} is ready`
export const ticketNotLinkedText = (key: string): string => `${key} is not linked to its terminal`
const NOT_LINKED_DETAIL = 'The link file could not be written. Claude was told to link the ticket itself.'

// Tie the terminal that is about to open to its ticket. The link is written first, under
// the id the pane will get, so the prompt can say truthfully whether it is there.
async function linkPane(paneStableId: string, ticket: PmTicket): Promise<boolean> {
  const { key, taskId, projectId, release } = ticket
  try {
    return await pmTicketService.writeLink(paneStableId, { key, taskId, projectId, release })
  } catch {
    return false
  }
}

// The branch suffix for a ticket's task: `slug`, or `slug-2`, `slug-3`, … when the branch
// it would give already exists or belongs to another task. Entering such a worktree would
// mix two pieces of work. A branch this same task got on an earlier try is its own.
async function freeSlugFor(
  project: ProjectNode,
  own: { id: string; key: string },
  slug: string,
  isWorktree: boolean
): Promise<string> {
  // Without a worktree git may have no answer (not a repo), and nothing is entered. With
  // one, an unanswered question must stop the launch.
  const ask = <T>(answer: Promise<T>, fallback: T): Promise<T> =>
    isWorktree ? answer : answer.catch(() => fallback)
  const [branches, listing] = await Promise.all([
    ask(gitService.branchesAt(project.path), []),
    ask(gitService.listWorktrees(project.path), null)
  ])
  const worktrees = listing?.worktrees ?? []
  // Lower case: on macOS two names that differ only in case are the same directory.
  const inGit = new Set(
    [...branches, ...worktrees.flatMap((w) => [w.branch ?? '', w.path.split('/').pop() ?? ''])].map((name) =>
      name.toLowerCase()
    )
  )
  const branchOf = (task: DailyPlanTask): string =>
    task.issueKey ? worktreeBranchForTask(task, task.issueKey).toLowerCase() : ''
  const tasks = dailyTaskRepo.getAll()
  const ofOthers = new Set(tasks.filter((task) => task.id !== own.id).map(branchOf))
  const mine = tasks.find((task) => task.id === own.id && task.issueKey === own.key)
  const ownBranch = mine ? branchOf(mine) : ''
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? slug : sanitizeSlug(`${slug}-${n}`)
    const branch = (candidate ? `${own.key}-${candidate}` : own.key).toLowerCase()
    if (!ofOthers.has(branch) && (branch === ownBranch || !inGit.has(branch))) return candidate
  }
}

function projectKeyOf(project: ProjectNode): string {
  return project.issueKeyPrefix?.trim() ?? ''
}

async function showMessage(title: string, message: string): Promise<void> {
  await promptConfirm({ title, message, confirmText: 'OK' })
}

class AgentComposerStore extends Store {
  projectId: string | null = null
  branches: string[] = []
  baseBranch: string = DEFAULT_BASE
  mode: ComposerMode = 'local'
  isPlanMode = false
  // The model and effort the new Claude session starts with (null = Claude's default).
  // Like Build/Plan they last for the app session and are not saved to disk.
  model: ClaudeModel | null = null
  effort: ClaudeEffort | null = null
  // Prefix the prompt with "ultrathink " (off in the composer).
  isUltrathink = false
  // The work status the new terminal gets (a configured WorkStatus id), or null.
  statusId: string | null = null
  // "Create ticket" ("/ticket-create", "/create-pm-ticket"): create a PianoPal PM ticket
  // before the terminal opens; its key names the task, the branch and the terminal.
  isCreatePmTicket = false
  // "/pm-ticket": shows the PM ticket key input. hasPmTicketKey mirrors whether that
  // input holds a non-blank key (the draft itself is not reactive).
  isPmTicketMode = false
  hasPmTicketKey = false
  isBusy = false
  // The PM ticket is being created (about half a minute): the composer is disabled.
  isCreatingTicket = false
  // Whether the start screen is what the content area shows (set by the content controller).
  isShown = false
  // Unfinished attempts of other projects the user has already agreed to leave behind.
  private agreedAttempts = new Set<string>()
  // The Daily Plan tags the filed ticket carries. `labels` is a snapshot of the tag
  // repo (which is not a reactive source) re-read on every refresh, so the dropdown
  // and the "/" menu pick up a tag added on the board meanwhile; `labelIds` is the
  // multi-select, reassigned (never mutated in place) so gea re-renders on a toggle.
  labels: DailyPlanTag[] = []
  labelIds: string[] = []
  // Bumped on every refresh. The project dropdown reads the sidebar tree (not a
  // reactive source), so a refresh that changes nothing else — the same project
  // still selected — must still force a re-render to pick up a tree that has since
  // been restored/edited. The view subscribes by writing it into its output.
  rev = 0

  // "/" menu: the entries matching what's typed after the slash, and the highlighted
  // one. Empty list = closed.
  slashItems: SlashItem[] = []
  slashIndex = 0

  get isSlashOpen(): boolean {
    return this.slashItems.length > 0
  }

  get activeSlashItem(): SlashItem | null {
    return this.slashItems[this.slashIndex] ?? null
  }

  // Re-evaluate the menu against the text at the caret. Writes only when the result
  // actually changed — every write re-renders the composer, and this runs per
  // keystroke.
  syncSlash(text: string, caret: number): void {
    const q = slashQueryAt(text, caret)
    const items = q ? slashItemsFor(q.query, this.labelIds, this.slashPicks()) : []
    const same =
      items.length === this.slashItems.length &&
      items.every((item, i) => item.id === this.slashItems[i].id && item.isOn === this.slashItems[i].isOn)
    if (same) return
    this.slashItems = items
    this.slashIndex = 0
  }

  private slashPicks(): SlashPicks {
    return {
      statusId: this.statusId,
      isCreatePmTicket: this.isCreatePmTicket,
      isPmTicketMode: this.isPmTicketMode
    }
  }

  closeSlash(): void {
    if (this.slashItems.length) this.slashItems = []
    this.slashIndex = 0
  }

  moveSlash(delta: number): void {
    const count = this.slashItems.length
    if (!count) return
    this.slashIndex = (this.slashIndex + delta + count) % count
  }

  // Apply a "/" entry: it switches the project / plan mode / run mode, toggles a label,
  // sets the work status or flips a PM switch, and the token is cut back out of the
  // prompt. Returns the new text + caret for the textarea.
  applySlash(item: SlashItem, text: string, caret: number): { text: string; caret: number } {
    if (item.kind === 'project' && item.projectId) void this.setProject(item.projectId)
    else if (item.kind === 'plan') this.setPlanMode(true)
    else if (item.kind === 'build') this.setPlanMode(false)
    else if (item.kind === 'local' || item.kind === 'worktree') this.setMode(item.kind)
    else if (item.kind === 'label' && item.labelId) this.toggleLabel(item.labelId)
    else if (item.kind === 'status' && item.statusId) this.setStatus(item.statusId)
    else if (item.kind === 'create-pm-ticket') this.toggleCreatePmTicket()
    else if (item.kind === 'pm-ticket') this.togglePmTicketMode()

    const q = slashQueryAt(text, caret)
    const next = q ? textWithoutSlash(text, q.start, caret) : { text, caret }
    this.closeSlash()
    setDraft(next.text, next.caret)
    return next
  }

  // The dropdown itself is the shared ProjectSelect (it reads the sidebar tree); the
  // store only tracks which project is picked.
  get selectedProject(): ProjectNode | null {
    return this.projectId ? findProjectById(state.tree, this.projectId) : null
  }

  // Re-seed the selection from the sidebar and load that project's branches. Called
  // every time the empty state is shown, so a project added in the meantime shows up
  // — and a removed one doesn't stay selected.
  async refresh(): Promise<void> {
    // Re-shown while a ticket is being created: the picks belong to that submit.
    if (this.isCreatingTicket) return
    const projects = projectTree(state.tree).map((entry) => entry.p).filter((p) => p.path)
    if (!projects.some((p) => p.id === this.projectId)) {
      this.projectId = projects[0]?.id ?? null
    }
    this.loadLabels()
    await this.loadBranches(true)
    this.rev++
  }

  // Re-snapshot the tag repo (§5.3: fresh objects, never the repo's own records) and
  // drop any picked label that has since been deleted on the board.
  private loadLabels(): void {
    this.labels = dailyTagRepo.getAll().map((tag) => ({ ...tag }))
    const live = new Set(this.labels.map((tag) => tag.id))
    const kept = this.labelIds.filter((id) => live.has(id))
    if (kept.length !== this.labelIds.length) this.labelIds = kept
  }

  // The picked labels, in repo order (not pick order) so the button caption is stable.
  get selectedLabels(): DailyPlanTag[] {
    return this.labels.filter((tag) => this.labelIds.includes(tag.id))
  }

  isLabelOn(id: string): boolean {
    return this.labelIds.includes(id)
  }

  // Reassigned, never spliced: gea only re-renders on a field write.
  toggleLabel(id: string): void {
    this.labelIds = this.labelIds.includes(id)
      ? this.labelIds.filter((x) => x !== id)
      : [...this.labelIds, id]
  }

  clearLabels(): void {
    if (this.labelIds.length) this.labelIds = []
  }

  async setProject(id: string): Promise<void> {
    if (id === this.projectId) return
    this.projectId = id
    await this.loadBranches()
  }

  // Local branches of the selected project, most-recently-committed first. Prefer
  // `main` as the base when it exists — that's what worktrees branched off before
  // the base became selectable.
  private async loadBranches(isReshown = false): Promise<void> {
    const project = this.selectedProject
    if (!project?.path) {
      this.branches = []
      this.baseBranch = DEFAULT_BASE
      return
    }
    // A failure here (not a repo, git missing) must not keep the start screen from
    // rendering — fall back to no branch list.
    let branches: string[] = []
    try {
      branches = await gitService.branchesAt(project.path)
    } catch {
      branches = []
    }
    this.branches = branches
    // A draft waiting for its ticket retry keeps the base it was submitted with.
    const hasAttempt = !!pmTicketAttemptRepo.get(projectKeyOf(project))
    if (isReshown && hasAttempt && draft.trim() && branches.includes(this.baseBranch)) return
    this.baseBranch = branches.includes(DEFAULT_BASE) ? DEFAULT_BASE : branches[0] ?? DEFAULT_BASE
  }

  setShown(isShown: boolean): void {
    if (this.isShown !== isShown) this.isShown = isShown
  }

  setBaseBranch(branch: string): void {
    this.baseBranch = branch
  }

  setMode(mode: ComposerMode): void {
    this.mode = mode
  }

  setPlanMode(isPlan: boolean): void {
    this.isPlanMode = isPlan
  }

  // Picking a model drops an effort the new model does not accept (back to Default).
  setModel(model: ClaudeModel | null): void {
    this.model = model
    this.effort = resolveEffort(model, this.effort)
  }

  // An effort the current model does not accept is ignored.
  setEffort(effort: ClaudeEffort | null): void {
    if (effort && !effortsForModel(this.model).includes(effort)) return
    this.effort = effort
  }

  toggleUltrathink(): void {
    this.isUltrathink = !this.isUltrathink
  }

  // The configured status the chip shows. An id that is no longer configured reads as
  // no status at all.
  get selectedStatus(): WorkStatus | null {
    if (!this.statusId) return null
    return findWorkStatus(resolveWorkStatuses(settings.workStatuses), this.statusId) ?? null
  }

  // Single choice: picking the current status clears it, picking another one replaces
  // it. An id that is not configured is ignored.
  setStatus(id: string): void {
    if (this.statusId === id) {
      this.statusId = null
      return
    }
    if (!findWorkStatus(resolveWorkStatuses(settings.workStatuses), id)) return
    this.statusId = id
  }

  clearStatus(): void {
    this.statusId = null
  }

  toggleCreatePmTicket(): void {
    this.isCreatePmTicket = !this.isCreatePmTicket
  }

  // Turning the key input off also empties it, so a hidden key never reaches the prompt.
  togglePmTicketMode(): void {
    if (this.isPmTicketMode) {
      this.isPmTicketMode = false
      this.setPmTicketKey('')
      return
    }
    this.isPmTicketMode = true
  }

  // Non-reactive draft write; the store is only touched when the key goes from blank
  // to filled or back.
  setPmTicketKey(text: string): void {
    pmKeyDraft = text
    const has = text.trim().length > 0
    if (has !== this.hasPmTicketKey) this.hasPmTicketKey = has
  }

  // The per-ticket picks go back to their defaults once a ticket is filed.
  private resetFilingPicks(): void {
    this.statusId = null
    this.isCreatePmTicket = false
    this.isPmTicketMode = false
    this.setPmTicketKey('')
  }

  // Say what went wrong: in a dialog while the composer is in front, else as a
  // notification, so a dialog never takes the keys the user is typing somewhere else.
  private async report(title: string, message: string): Promise<void> {
    if (this.isShown) return showMessage(title, message)
    pushNotification('', title, '', message)
    appService.notify(title, message)
  }

  // Which attempt this submit continues. The same text is the same work. Other text may be
  // an edit or something new, and only the user knows. Every way out of these dialogs other
  // than their named button creates nothing. Null = the user backed out.
  private async attemptFor(projectKey: string, text: string): Promise<PmTicketAttempt | null> {
    const fresh = { id: projectKey, ref: uid('task'), firstTryAt: new Date().toISOString(), text, created: null }
    const previous = pmTicketAttemptRepo.get(projectKey)
    if (!previous) return fresh
    if (previous.text === text) return previous
    const key = previous.created?.key
    const isSame = await promptConfirm({
      title: key ? `Use ticket ${key}?` : 'Is this the same work?',
      message: key
        ? `Ticket ${key} was created for an earlier text, and its terminal did not open. Use it for this work, or cancel to create a new one instead.`
        : 'An earlier try with another text did not finish, and its ticket may exist. If this is the same work, that ticket is used when it is found. If it is new work, cancel to create a new ticket instead.',
      confirmText: key ? `Use ${key}` : 'Same work'
    })
    if (isSame) return { ...previous, text }
    const isNew = await promptConfirm({
      title: 'Create a new ticket?',
      message: key ? `Ticket ${key} stays on the board without a terminal.` : 'The earlier try is forgotten.',
      confirmText: 'New ticket'
    })
    return isNew ? fresh : null
  }

  // Another project has an unfinished attempt: the user may have only switched the project
  // for the same work, which would then get a second ticket. Asked once per attempt.
  private async confirmOtherAttempts(projectKey: string): Promise<boolean> {
    const pairOf = (attempt: PmTicketAttempt): string => `${attempt.ref} ${projectKey}`
    const others = pmTicketAttemptRepo
      .getAll()
      .filter((attempt) => attempt.id !== projectKey && !this.agreedAttempts.has(pairOf(attempt)))
    if (!others.length) return true
    const names = others.map((attempt) => attempt.created?.key ?? `one in ${attempt.id} that may exist`).join(', ')
    const isAgreed = await promptConfirm({
      title: `Create a ticket in ${projectKey}?`,
      message: `There is an unfinished ticket in another project: ${names}. It is kept, and this creates a separate ticket in ${projectKey}.`,
      confirmText: 'Create ticket'
    })
    if (isAgreed) others.forEach((attempt) => this.agreedAttempts.add(pairOf(attempt)))
    return isAgreed
  }

  // Create the PM ticket for this submit, or pick up the one an earlier try created (see
  // PmTicketAttempt). Null when there is none: the user backed out, or it failed and the
  // reason has been shown. The draft and picks are untouched then.
  private async createTicket(
    project: ProjectNode,
    projectKey: string,
    typed: string,
    request: string
  ): Promise<{ ref: string; ticket: PmTicket } | null> {
    const previous = pmTicketAttemptRepo.get(projectKey)
    const attempt = await this.attemptFor(projectKey, typed)
    if (!attempt) return null
    if (!attempt.created && !(await this.confirmOtherAttempts(projectKey))) return null
    // Saved before the run starts: a quit in the middle leaves the outcome unknown.
    pmTicketAttemptRepo.upsert(attempt)
    if (attempt.created) return { ref: attempt.ref, ticket: attempt.created }

    this.isCreatingTicket = true
    let result: PmTicketResult | null = null
    try {
      result = await pmTicketService.create({
        cwd: project.path,
        request,
        title: getTitleDraft().trim(),
        projectKey,
        base: this.baseBranch,
        ref: attempt.ref,
        retrySince: attempt.ref === previous?.ref ? attempt.firstTryAt : null
      })
    } catch {
      result = null
    } finally {
      this.isCreatingTicket = false
    }
    if (result?.ok) {
      pmTicketAttemptRepo.upsert({ ...attempt, created: result.ticket })
      return { ref: attempt.ref, ticket: result.ticket }
    }
    if (result && NOTHING_CREATED.has(result.reason)) {
      // This try changed nothing, so what was known before it still holds.
      if (previous) pmTicketAttemptRepo.upsert(previous)
      else pmTicketAttemptRepo.remove(projectKey)
    }
    await this.report(TICKET_FAILED_TITLE, `${result?.message ?? TICKET_NO_ANSWER} ${TICKET_RETRY_HINT}`)
    return null
  }

  private launchPicks() {
    return {
      base: this.baseBranch,
      isPlanMode: this.isPlanMode,
      model: this.model,
      effort: this.effort,
      isUltrathink: this.isUltrathink
    }
  }

  private resetAfterSubmit(): void {
    setDraft('')
    resetTicketMeta()
    this.resetFilingPicks()
    attachmentsStore.clear()
  }

  // File the task of a created PM ticket and open its terminal. False when no terminal
  // opened: the ticket exists by now, so its attempt stays and the next submit uses it.
  private async launchTicket(task: DailyPlanTask, project: ProjectNode, ticket: PmTicket): Promise<boolean> {
    const isWorktree = this.mode === 'worktree'
    const statusId = this.selectedStatus?.id ?? null
    // From the moment the tab is there the work has started, whatever happens later.
    let opened: OpenedTab | null = null
    const markOpened = (tab: OpenedTab): void => {
      opened = tab
      pmTicketAttemptRepo.remove(projectKeyOf(project))
      if (statusId) setTabWorkStatus(tab.tabId, statusId)
    }
    try {
      const slug = await freeSlugFor(project, { id: task.id, key: ticket.key }, task.worktreeSlug ?? '', isWorktree)
      task.worktreeSlug = slug || undefined
      dailyTaskRepo.upsert(task)

      const paneStableId = crypto.randomUUID()
      const isLinked = await linkPane(paneStableId, ticket)
      if (!isLinked) pushNotification('', ticketNotLinkedText(ticket.key), '', NOT_LINKED_DETAIL)

      // The user may have gone to another terminal during the wait. Then the new one opens
      // behind it, and this submit is over as soon as it is there: the setup scripts can
      // take minutes, and the composer must be free again before that.
      const launched = new Promise<void>((resolve, reject) => {
        openTaskInTerminal(task, () => {}, isWorktree, {
          ...this.launchPicks(),
          promptPreamble: buildPmPreamble({ createdKey: ticket.key, isLinked, existingKey: '' }),
          paneStableId,
          isBackground: () => !this.isShown,
          onOpened: (tab) => {
            markOpened(tab)
            if (!tab.isBackground) return
            const text = ticketReadyText(ticket.key)
            pushNotification(tab.paneId, ticket.key, '', text, { kind: 'pane', event: 'done', paneStableId })
            appService.notify('Crafterm', text, tab.paneId)
            resolve()
          }
        }).then((tabId) => {
          if (tabId && !opened) markOpened({ tabId, paneId: '', isBackground: false })
          resolve()
        }, reject)
      })
      await launched
    } catch (error) {
      console.warn('[composer] opening the ticket terminal failed', error)
    }
    if (opened) return true
    await this.report(ticketNotOpenedTitle(ticket.key), NOT_OPENED_HINT)
    return false
  }

  // File the typed text as a ticket in the selected project and hand it to a Claude
  // terminal — in a worktree branched off the chosen base, or in the project itself. With
  // "Create ticket" on, the PM ticket comes first and gives the task its key and title.
  // Returns true when the ticket was filed (the prompt was consumed), so the view
  // knows to clear the textarea; a refused submit keeps the text for another try.
  async submit(text: string): Promise<boolean> {
    const typed = text.trim()
    if (!typed || this.isBusy) return false
    const project = this.selectedProject
    if (!project) {
      await showMessage('No project', 'Add a project to the sidebar first, then start work from here.')
      return false
    }
    // openTaskInTerminal needs an issue key (the worktree branch is named after it),
    // so check the prefix before filing a ticket we'd have to abandon.
    const projectKey = projectKeyOf(project)
    if (!projectKey) {
      await showMessage(
        'No issue key prefix',
        `Set an issue key prefix on “${project.name}” (project settings) so tickets can be keyed.`
      )
      return false
    }

    this.isBusy = true
    try {
      // Pasted images are files on disk by now; their paths ride at the end of the
      // description, which is how the Claude session gets at the pictures. The title
      // is derived from the TYPED text only, so an attachment never leaks into it.
      const full = withAttachmentPaths(typed, attachmentsStore.entries)
      const existingKey = this.isPmTicketMode ? getPmTicketKeyDraft().trim() : ''
      const isCreating = this.isCreatePmTicket && !existingKey
      const attempt = isCreating ? await this.createTicket(project, projectKey, typed, full) : null
      if (isCreating && !attempt) return false
      const ticket = attempt?.ticket ?? null

      const now = Date.now()
      const date = todayKey()
      // The title box (auto-filled from the prompt, hand-editable) labels the ticket;
      // the full prompt rides in the description so openTaskInTerminal still hands
      // Claude everything that was typed. An emptied title falls back to the prompt.
      const title = ticket?.title ?? (getTitleDraft().trim() || typed.slice(0, COMPOSER_TITLE_MAX))
      const slug =
        ticket && !(isBranchTouched && branchDraft) ? sanitizeSlug(ticket.slug) : sanitizeSlug(getBranchDraft())
      const task: DailyPlanTask = {
        id: attempt?.ref ?? uid('task'),
        title,
        description: full !== title ? full : undefined,
        issueKey: ticket?.key,
        isBoardKey: ticket ? true : undefined,
        worktreeSlug: slug || undefined,
        date,
        status: 'todo',
        priority: 'medium',
        tagIds: this.labelIds.slice(),
        projectId: project.id,
        order: nextOrder(date, 'todo'),
        createdAt: now,
        updatedAt: now
      }
      if (ticket) {
        if (!(await this.launchTicket(task, project, ticket))) return false
        this.resetAfterSubmit()
        return true
      }
      dailyTaskRepo.upsert(task)
      // The PM instructions ride in the prompt only: they are never written into the
      // ticket above. A status id that is no longer configured is dropped here.
      const promptPreamble = buildPmPreamble({ createdKey: null, isLinked: false, existingKey })
      const statusId = this.selectedStatus?.id ?? null
      const tabId = await openTaskInTerminal(task, () => {}, this.mode === 'worktree', {
        ...this.launchPicks(),
        promptPreamble: promptPreamble || undefined
      })
      if (tabId && statusId) setTabWorkStatus(tabId, statusId)
      // Clear the draft only after the terminal is up: the Cmd+Enter keyup still
      // fires on the textarea (whose value is the old text) and its selection
      // handler writes that value back into the draft — clearing here, after the
      // keyup has come and gone, is what makes the empty draft stick. A failed
      // launch (throw above) keeps the draft, so the prompt survives for a retry.
      this.resetAfterSubmit()
      return true
    } finally {
      this.isBusy = false
    }
  }
}

export default new AgentComposerStore()
