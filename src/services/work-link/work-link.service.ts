import { randomUUID } from 'crypto'
import type { PaneTerminal } from '@core/services/terminal.manager/terminal.manager.types'
import { isAtLimit } from '@services/slack/slack-job.service'
import type { SlackJobPlace, SlackJobReason, SlackJobRepo, SlackSessionCount, SlackTicketPanes } from '@services/slack/slack.types'
import { loadWorkLinks, saveWorkLinks } from './work-link-store.service'
import { branchOfTicket, parseWorkLink, repoOfTicket, ticketPrompt } from './work-link.utils'
import type {
  WorkLink,
  WorkLinkDrop,
  WorkLinkFailure,
  WorkLinkPlace,
  WorkLinkReason,
  WorkLinkRecord,
  WorkLinkStart,
  WorkLinkStatus
} from './work-link.types'

const TICK_MS = 3_000
const WINDOW_TIMEOUT_MS = 60_000
const CLAUDE_TIMEOUT_MS = 5 * 60_000 // once the worktree and its setup are done
const START_TIMEOUT_MS = 15 * 60_000
const WAITING_MAX = 10 // links the window has not answered yet
const UNTOLD_MAX = 20
const KEPT_MAX = 2_000
const REPEAT_MS = 30_000 // the same message or the same session is shown once in this time
const REFUSALS_MAX = 5 // different messages in that time
const RESTORE_MS = 60_000 // until Claude runs again in a terminal that was opened again

// What was shown lately. Any page can open one link after the other.
class Lately {
  private readonly shownAt = new Map<string, number>()

  constructor(private readonly max = Infinity) {}

  has(what: string, now: number): boolean {
    for (const [key, at] of this.shownAt) if (now - at >= REPEAT_MS) this.shownAt.delete(key)
    return this.shownAt.has(what) || this.shownAt.size >= this.max
  }

  add(what: string, now: number): void {
    this.shownAt.set(what, now)
  }
}

// The main window, as far as a link needs it.
export interface WorkLinkWindow {
  isReady: () => boolean // its sidebar is loaded and it listens
  open: () => void // opens a closed window; one that is open stays where it is
  show: () => void // brings it to the front
  ask: (link: { key: string }) => void
  start: (start: WorkLinkStart) => void
  reveal: (paneStableIds: string[]) => void
  failed: (failure: WorkLinkFailure) => void
}

export interface WorkLinkDeps {
  statePath: () => string
  window: WorkLinkWindow
  writePrompt: (paneStableId: string, prompt: string) => string
  removePrompt: (paneStableId: string) => void
  removeAllPrompts: () => void
  place: (repo: SlackJobRepo, branch: string, projectPaths: string[]) => Promise<SlackJobPlace | SlackJobReason>
  terminal: (paneStableId: string) => PaneTerminal | null
  linkedPanes: (key: string) => string[] // the panes that Claude linked to the ticket
  slackSessions: () => SlackSessionCount
  slackPanes: (key: string) => SlackTicketPanes
  isShuttingDown: () => boolean
  now: () => number
}

// A link whose session is being started.
interface Run extends WorkLink {
  repo: SlackJobRepo
  paneStableId: string
  at: number
  offeredAt: number // 0 until the window was there to take it
  record: WorkLinkRecord | null // once the window wants a new session
  preparedAt: number
  isOpened: boolean | null // what the window said about the worktree
  openedAt: number
  hadTerminal: boolean
}

// Starts Claude sessions for tickets whose link was clicked in the browser. The window is asked
// again until it answers, because a link may have started the app. A link is on disk before
// anything is started for it, and none starts a second session. No Electron here: work-link.main.ts
// wires the real window, files and terminals.
export class WorkLinks {
  private isAllowed: boolean | null = null
  private saved: WorkLinkRecord[] = []
  private readonly runs = new Map<string, Run>()
  private question: WorkLink | null = null
  private untold: WorkLinkFailure[] = []
  private readonly sessionsShown = new Lately()
  private readonly refusalsTold = new Lately(REFUSALS_MAX)
  private isUnsaved = false
  private timer: NodeJS.Timeout | null = null
  private isStopped = false

  constructor(private readonly deps: WorkLinkDeps) {}

  // Takes over what an earlier run of the app left. What it was starting is not started again.
  start(): void {
    const { isAllowed, links } = loadWorkLinks(this.deps.statePath())
    this.isAllowed = isAllowed
    this.saved = links
    this.deps.removeAllPrompts()
    const interrupted = links.filter((link) => link.state === 'starting')
    for (const record of interrupted) {
      // Its terminal may be there, with Claude in it.
      record.state = 'running'
      this.tell(record, 'interrupted')
    }
    if (interrupted.length) this.persist()
  }

  dispose(): void {
    if (this.isUnsaved) this.persist()
    this.isStopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  status(): WorkLinkStatus {
    return { isAllowed: this.isAllowed === true }
  }

  // Off holds whatever the disk says, and is saved as soon as that works; on is refused when it
  // cannot be saved.
  setAllowed(isAllowed: boolean): boolean {
    const previous = this.isAllowed
    this.isAllowed = isAllowed
    if (this.persist()) return true
    if (isAllowed) this.isAllowed = previous
    return !isAllowed
  }

  // An address that the system handed to Crafterm. Any page can have opened it.
  open(address: unknown): void {
    if (this.isQuitting()) return this.drop('quitting')
    const link = parseWorkLink(address)
    if (typeof link === 'string') return this.drop(link)
    const { ref, key } = link
    if (this.runs.has(ref) || this.saved.some((r) => r.ref === ref)) return this.drop('known_ref', ref)
    if (this.isAllowed === false) return this.refuse(link, 'off')
    if (!repoOfTicket(key)) return this.refuse(link, 'unknown_project')
    if (this.question && !this.isAllowed) return this.question.key === key ? this.drop('question_open', ref) : this.refuse(link, 'question_open')
    this.deps.window.open()
    if (this.isAllowed) return this.begin(link)
    this.question = link
    this.deps.window.show()
    this.tick()
  }

  // The user's answer to the question whether links may start sessions. Without one the next link
  // asks again.
  answer(isAllowed: boolean | null): void {
    const link = this.question
    if (!link) return
    this.question = null
    if (isAllowed === null) return this.drop('put_off', link.ref)
    const isStored = this.setAllowed(isAllowed)
    if (!isAllowed) return this.drop('declined', link.ref)
    if (isStored) this.begin(link)
    else this.refuse(link, 'not_stored')
  }

  // The window listens, for the first time or again after it was closed.
  windowReady(): void {
    this.tick()
  }

  private begin(link: WorkLink): void {
    const repo = repoOfTicket(link.key)
    if (!repo) return this.refuse(link, 'unknown_project')
    if (this.sessionsShown.has(link.key, this.deps.now())) return this.drop('just_shown', link.ref)
    const other = [...this.runs.values()].find((run) => run.key === link.key)
    const starting = [...(other ? [other.paneStableId] : []), ...this.deps.slackPanes(link.key).starting]
    if (starting.length) {
      this.deps.window.show()
      if (this.deps.window.isReady()) this.deps.window.reveal(starting)
      this.useUp(link, starting[0])
      return this.drop('already_starting', link.ref)
    }
    if (this.runs.size >= WAITING_MAX) return this.refuse(link, 'busy')
    this.runs.set(link.ref, {
      ...link,
      repo,
      paneStableId: randomUUID(),
      at: this.deps.now(),
      offeredAt: 0,
      record: null,
      preparedAt: 0,
      isOpened: null,
      openedAt: 0,
      hadTerminal: false
    })
    this.log(link.ref, 'taken')
    this.tick()
  }

  // The window found an open session of the ticket and shows it, or its own window did.
  shown(ref: string, isPoppedOut: boolean): void {
    const run = this.runs.get(ref)
    if (!run || run.record) return
    this.runs.delete(ref)
    if (!isPoppedOut) this.deps.window.show()
    this.useUp(run, run.paneStableId)
    this.log(ref, 'open session shown')
  }

  // The link showed a session. It does so once, and the ticket's next link not at once.
  private useUp({ ref, key }: WorkLink, paneStableId: string): void {
    this.sessionsShown.add(key, this.deps.now())
    this.saved = this.kept([...this.saved, { ref, key, paneStableId, state: 'done', at: this.deps.now() }])
    this.persist()
  }

  // The newest records. Those of sessions stay before those that only say that a link was used.
  private kept(records: WorkLinkRecord[]): WorkLinkRecord[] {
    let extra = records.length - KEPT_MAX
    return records.filter((r) => r.state !== 'done' || extra-- <= 0).slice(-KEPT_MAX)
  }

  // The ticket has no open session here. Returns where to create the worktree, once per link, or
  // null when nothing may be started.
  async prepare(ref: string, projectPaths: string[]): Promise<WorkLinkPlace | null> {
    const run = this.runs.get(ref)
    if (!run || run.record) return null
    // A job from Slack may have come since the link was taken. It has the ticket then.
    if (this.deps.slackPanes(run.key).starting.length) {
      this.runs.delete(ref)
      this.drop('already_starting', ref)
      return null
    }
    const refused = this.isAllowed !== true ? 'off' : this.isBusy() ? 'busy' : this.record(run) ? null : 'not_stored'
    if (refused) return this.fail(run, refused)
    const branch = branchOfTicket(run.key)
    const place = await this.deps.place(run.repo, branch, projectPaths).catch(() => 'worktree_failed' as const)
    if (this.isQuitting() || this.runs.get(ref) !== run) return null
    if (this.isAllowed !== true) return this.fail(run, 'off')
    if (typeof place === 'string') return this.fail(run, place === 'unknown_repo' ? place : 'worktree_failed')
    try {
      const promptFile = this.deps.writePrompt(run.paneStableId, ticketPrompt(run.key, run.repo))
      run.preparedAt = this.deps.now()
      this.log(ref, 'worktree requested')
      const { path, base } = place
      return { path, base, branch, title: run.key, paneStableId: run.paneStableId, promptFile }
    } catch {
      return this.fail(run, 'claude_not_started')
    }
  }

  // The window is done with the worktree and its setup, or could not create it.
  opened(ref: string, isOk: boolean): void {
    const run = this.runs.get(ref)
    if (!run?.preparedAt || run.isOpened !== null) return
    run.isOpened = isOk
    run.openedAt = this.deps.now()
    this.log(ref, isOk ? 'worktree created' : 'worktree not created')
  }

  // The sessions from Slack count too: the limits are for everything that starts by itself.
  private isBusy(): boolean {
    return isAtLimit(this.sessions(), this.deps.slackSessions())
  }

  // The sessions that links started: those on their way, and those in which Claude still runs.
  sessions(): SlackSessionCount {
    return { starting: this.starting().length, running: this.running().length }
  }

  // Whether one of them works on the ticket.
  isTicketOpen(key: string): boolean {
    return [...this.starting(), ...this.running()].some((session) => session.key === key)
  }

  private starting(): Run[] {
    return [...this.runs.values()].filter((run) => run.record)
  }

  private running(): WorkLinkRecord[] {
    return this.saved.filter((r) => r.state === 'running' && this.isClaudeIn(r.paneStableId))
  }

  private isClaudeIn(paneStableId: string): boolean {
    return this.deps.terminal(paneStableId)?.foreground() === 'claude'
  }

  // Writes the link down as used. False when that failed: then nothing may start.
  private record(run: Run): boolean {
    const { ref, key, paneStableId, at } = run
    const record: WorkLinkRecord = { ref, key, paneStableId, state: 'starting', at }
    const previous = this.saved
    this.saved = this.kept([...previous, record])
    if (this.persist()) {
      run.record = record
      return true
    }
    this.saved = previous
    return false
  }

  // One round: what the window still has to hear, and how far each start is.
  private tick(): void {
    if (this.isQuitting()) return
    if (this.isUnsaved) this.persist()
    const { window } = this.deps
    if (window.isReady()) {
      for (const failure of this.untold.splice(0)) window.failed(failure)
      if (this.question) window.ask({ key: this.question.key })
    }
    for (const run of [...this.runs.values()]) this.watch(run)
    this.schedule()
  }

  private watch(run: Run): void {
    const now = this.deps.now()
    if (!run.record) {
      if (this.isAllowed !== true) return void this.fail(run, 'off')
      const isLate = run.offeredAt ? now - run.offeredAt > WINDOW_TIMEOUT_MS : now - run.at > START_TIMEOUT_MS
      if (isLate) return void this.fail(run, 'window_silent')
      if (!this.deps.window.isReady()) return
      run.offeredAt ||= now
      return this.deps.window.start({ ref: run.ref, paneStableIds: this.panesOf(run.key) })
    }
    if (!run.preparedAt) return
    if (this.isClaudeIn(run.paneStableId)) return this.finish(run, 'running')
    const isOpen = this.deps.terminal(run.paneStableId) !== null
    if (run.hadTerminal && !isOpen) return void this.fail(run, 'claude_not_started')
    run.hadTerminal = isOpen
    if (run.isOpened === false) return void this.fail(run, 'worktree_failed')
    const isLate = run.isOpened ? now - run.openedAt > CLAUDE_TIMEOUT_MS : now - run.preparedAt > START_TIMEOUT_MS
    if (isLate) this.fail(run, 'claude_not_started')
  }

  // Where a session of the ticket may be open: started here, newest first, or linked by Claude. A
  // start that failed left no session, only perhaps a terminal that says why. A terminal in which
  // Claude ended is none either; one that is not loaded resumes Claude, and may just be doing so.
  private panesOf(key: string): string[] {
    const own = this.saved.filter((r) => r.key === key && r.state === 'running').map((r) => r.paneStableId)
    const all = new Set([...own.reverse(), ...this.deps.slackPanes(key).running, ...this.deps.linkedPanes(key)])
    return [...all].filter((id) => !this.hasClaudeEnded(id))
  }

  private hasClaudeEnded(paneStableId: string): boolean {
    const terminal = this.deps.terminal(paneStableId)
    return terminal !== null && terminal.foreground() !== 'claude' && this.deps.now() - terminal.startedAt > RESTORE_MS
  }

  private fail(run: Run, reason: WorkLinkReason): null {
    this.finish(run, 'done', reason)
    return null
  }

  // The prompt goes with the start: a shell that comes to it later finds none and starts no work.
  private finish(run: Run, state: 'running' | 'done', reason?: WorkLinkReason): void {
    this.runs.delete(run.ref)
    if (run.record) {
      this.deps.removePrompt(run.paneStableId)
      run.record.state = state
      this.persist()
    }
    if (!reason) return this.log(run.ref, 'started')
    if (run.record) this.tell(run, reason)
    else this.refuse(run, reason)
  }

  // Nothing was started for the link, so there may be any number of these.
  private refuse(link: WorkLink, reason: WorkLinkReason): void {
    const what = `${link.key} ${reason}`
    if (this.refusalsTold.has(what, this.deps.now())) return this.drop('just_told', link.ref)
    this.refusalsTold.add(what, this.deps.now())
    this.tell(link, reason)
  }

  private tell({ ref, key }: WorkLink, reason: WorkLinkReason): void {
    console.warn(`[work-link] ${ref} failed: ${reason}`)
    this.untold = [...this.untold, { key, reason }].slice(-UNTOLD_MAX)
    if (this.deps.window.isReady()) for (const failure of this.untold.splice(0)) this.deps.window.failed(failure)
    this.schedule()
  }

  private drop(reason: WorkLinkDrop, ref = 'link'): void {
    console.info(`[work-link] ${ref} dropped: ${reason}`)
  }

  private log(ref: string, step: string): void {
    console.info(`[work-link] ${ref} ${step}`)
  }

  private persist(): boolean {
    try {
      saveWorkLinks(this.deps.statePath(), { isAllowed: this.isAllowed, links: this.saved })
      this.isUnsaved = false
    } catch {
      if (!this.isUnsaved) console.warn('[work-link] state not saved')
      this.isUnsaved = true
      this.schedule() // tried again
    }
    return !this.isUnsaved
  }

  private isQuitting(): boolean {
    return this.isStopped || this.deps.isShuttingDown()
  }

  private schedule(): void {
    if (this.timer || this.isStopped || !(this.runs.size || this.question || this.untold.length || this.isUnsaved)) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.tick()
    }, TICK_MS)
  }
}
