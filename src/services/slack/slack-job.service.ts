import { randomUUID } from 'crypto'
import type { PaneTerminal } from '@core/services/terminal.manager/terminal.manager.types'
import { isUnsure, SlackError, type SlackApi } from './slack-api.service'
import { isUnchanged, mayStillMerge, readJob, sourceKeysOf, type SlackJobReader } from './slack-job-source.service'
import { namedStatus } from './slack-job-status.utils'
import { JOB_VALID_S, acceptedText, finalText, jobPrompt, parseJob } from './slack-job.utils'
import { isNewerTs } from './slack-text.utils'
import type {
  SlackChannelMessage,
  SlackConfig,
  SlackFailureReason,
  SlackJob,
  SlackJobPlace,
  SlackJobOutcome,
  SlackJobPointer,
  SlackJobReason,
  SlackJobRecord,
  SlackJobRepo,
  SlackJobStart,
  SlackJobStatus,
  SlackJobStatusTitle,
  SlackOtherSessions,
  SlackSessionCount,
  SlackThread,
  SlackTicketPanes
} from './slack.types'

const POLL_MS = 10_000
// Longer than a job is valid, so that one read too late is still answered.
const LOOKBACK_S = JOB_VALID_S + 4 * 60
const KEEP_MS = 24 * 60 * 60_000
const WINDOW_TIMEOUT_MS = 60_000
const CLAUDE_TIMEOUT_MS = 5 * 60_000 // once the worktree and its setup are done
const START_TIMEOUT_MS = 15 * 60_000
const BACKOFF_MS = 5_000
const BACKOFF_MAX_MS = 5 * 60_000
const IGNORED_MAX = 500
// A flood of jobs must leave Slack's limits to the connected sessions.
const JOBS_PER_ROUND = 2
const POSTS_PER_ROUND = 1
const READ_TRIES = 3
const TELL_TRIES = 5

// Failures that concern every job alike. Any other one is the trouble of the job it happened to.
const SHARED: SlackFailureReason[] = ['network', 'rate_limited', 'invalid_auth', 'not_configured', 'storage']

const STARTING_MAX = 2
const RUNNING_MAX = 5

// Whether one more session may be started by itself, next to all of these.
export function isAtLimit(...counts: SlackSessionCount[]): boolean {
  const starting = counts.reduce((sum, count) => sum + count.starting, 0)
  return starting >= STARTING_MAX || counts.reduce((sum, count) => sum + count.running, starting) >= RUNNING_MAX
}

const backoff = (failures: number): number => Math.min(BACKOFF_MS * 2 ** (failures - 1), BACKOFF_MAX_MS)

// Claude is on its way, but one of the facts a connection needs is still missing.
const NOT_YET: SlackFailureReason[] = ['no_claude', 'no_session', 'no_transcript', 'nested_session']

// What the outside world does for a job: files, git and the window with the terminals.
export interface SlackJobDeps {
  // Stores the prompt where only this user can read it, and returns the path.
  writePrompt: (paneStableId: string, prompt: string) => string
  removePrompt: (paneStableId: string) => void
  // Removes what a crash left behind: every prompt but those of these panes.
  removeOtherPrompts: (paneStableIds: string[]) => void
  // Asks the main window to open the session; it answers through prepare() and opened().
  open: (start: SlackJobStart) => void
  place: (repo: SlackJobRepo, branch: string, projectPaths: string[]) => Promise<SlackJobPlace | SlackJobReason>
}

// What the jobs share with the bridge's connections.
export interface SlackJobHost {
  api: SlackApi
  config: () => SlackConfig
  isReady: () => boolean
  isAnsweringPermissions: () => boolean
  isQuitting: () => boolean
  botId: () => Promise<string>
  now: () => number
  pausedUntil: () => number
  spacePost: () => Promise<void>
  save: () => void // throws when the state cannot be written
  persist: () => void // tried again each round
  schedule: () => void
  terminal: (paneStableId: string) => PaneTerminal | null
  isConnected: (paneStableId: string) => boolean
  connect: (paneStableId: string, thread: SlackThread) => Promise<SlackFailureReason | null>
  onFailure: (e: unknown, failures: number) => void
  onRecovered: () => void
}

// A job as its message has it: no pointer when it is not in the agreed form.
interface FoundJob {
  id: string
  pointer: SlackJobPointer | null
}

// A job that is being started. Its text is only here, never in the saved record.
interface Run {
  job: SlackJob
  record: SlackJobRecord
  acceptedTs: string | null // of our own "accepted"
  isUnsure: boolean // "accepted" was sent and the answer got lost
  start: SlackJobStart | null // what the window is asked to open
  askedAt: number
  isPreparing: boolean
  preparedAt: number
  isOpened: boolean | null // what the window said about the worktree
  openedAt: number
  hadTerminal: boolean
}

// Starts Claude sessions for the jobs that @pianopal posts in the channel. It goes on in small
// steps, one per round of the bridge, so a slow start holds up no connected session. Every job
// is on disk before anything happens for it, and none is ever started a second time.
export class SlackJobs {
  isOn = false
  others: SlackOtherSessions = { sessions: () => ({ starting: 0, running: 0 }), isTicketOpen: () => false }
  private saved: SlackJobRecord[] = []
  private readonly runs = new Map<string, Run>()
  private readonly ignored = new Set<string>()
  private nextPollAt = 0
  private retryAt = 0
  private failures = 0
  private postsLeft = POSTS_PER_ROUND
  // What went wrong with single jobs, by the timestamp of their message.
  private readonly troubles = new Map<string, { count: number; retryAt: number }>()

  constructor(
    private readonly host: SlackJobHost,
    private readonly deps: SlackJobDeps
  ) {}

  // Takes over what an earlier run of the app left. A job it was starting is not started again.
  load(isOn: boolean, records: SlackJobRecord[]): void {
    this.isOn = isOn
    this.saved = records
    for (const record of records) {
      if (record.state !== 'accepting' && record.state !== 'starting') continue
      this.deps.removePrompt(record.paneStableId)
      const isConnected = this.host.isConnected(record.paneStableId)
      record.state = isConnected ? 'running' : 'done'
      record.owed = isConnected ? { state: 'started', merges: record.merges } : { state: 'failed', reason: 'interrupted' }
      this.log(record, isConnected ? 'started' : 'failed: interrupted')
    }
    this.deps.removeOtherPrompts(records.map((r) => r.paneStableId))
  }

  records(): SlackJobRecord[] {
    return this.saved
  }

  // Whether the pane's session is still being started, or its thread still waits for the outcome.
  isUnfinished(paneStableId: string): boolean {
    return this.saved.some(
      (r) => r.paneStableId === paneStableId && (r.owed || r.state === 'accepting' || r.state === 'starting')
    )
  }

  isActive(): boolean {
    return (this.isOn && this.host.isReady()) || this.runs.size > 0 || this.saved.some((r) => r.owed)
  }

  // What failed before may work now: another token, channel or setting.
  retryNow(): void {
    this.retryAt = 0
    this.nextPollAt = 0
  }

  // The token is about to go: give up what is being started, and say so while it still works.
  async stop(): Promise<void> {
    for (const run of [...this.runs.values()]) this.fail(run, 'off')
    try {
      await this.tell(true)
    } catch (e) {
      this.host.onFailure(e, 1)
    }
    for (const record of this.saved) record.owed = null
    this.host.persist()
  }

  async tick(): Promise<void> {
    this.forgetOld()
    this.postsLeft = POSTS_PER_ROUND
    for (const run of [...this.runs.values()]) {
      if (this.host.isQuitting()) return
      if (run.record.state === 'starting') await this.watch(run)
    }
    if (this.host.isQuitting() || this.host.now() < Math.max(this.retryAt, this.host.pausedUntil())) return
    try {
      for (const run of [...this.runs.values()]) {
        if (run.record.state === 'accepting') await this.alone(run.record.ts, () => this.claim(run))
      }
      await this.poll()
      await this.tell()
      if (this.failures) this.host.onRecovered()
      this.failures = 0
    } catch (e) {
      this.failures++
      this.retryAt = this.host.now() + backoff(this.failures)
      this.host.onFailure(e, this.failures)
    }
  }

  // Runs a step of one job. When only that job is in trouble it waits by itself, and the ones
  // behind it go on.
  private async alone(ts: string, step: () => Promise<void>): Promise<void> {
    if (this.isWaiting(ts)) return
    try {
      await step()
      this.troubles.delete(ts)
    } catch (e) {
      if (e instanceof SlackError && SHARED.includes(e.reason)) throw e
      const count = this.triesOf(ts) + 1
      this.troubles.set(ts, { count, retryAt: this.host.now() + backoff(count) })
      console.warn(`[slack] job step failed: ${e instanceof SlackError ? e.code : 'unknown'}`)
    }
  }

  private isWaiting(ts: string): boolean {
    return this.host.now() < (this.troubles.get(ts)?.retryAt ?? 0)
  }

  private triesOf(ts: string): number {
    return this.troubles.get(ts)?.count ?? 0
  }

  // ---- Reading the channel ----

  private async poll(): Promise<void> {
    const now = this.host.now()
    if (!this.isOn || !this.host.isReady() || this.host.isQuitting() || now < this.nextPollAt) return
    const { channelId } = this.host.config()
    const botUserId = await this.host.botId()
    const messages = await this.host.api.history(channelId, (now / 1000 - LOOKBACK_S).toFixed(6))
    this.nextPollAt = now + POLL_MS
    let left = JOBS_PER_ROUND
    for (const message of messages.sort((a, b) => (isNewerTs(a.ts, b.ts) ? 1 : -1))) {
      if (!this.isOn || this.host.isQuitting() || this.host.config().channelId !== channelId) return
      const found = this.isWaiting(message.ts) ? null : this.jobIn(message, channelId, botUserId)
      if (!found) continue
      if (left-- === 0) return
      await this.alone(message.ts, () => this.consider(found, message.ts, channelId, botUserId))
    }
  }

  // The job in a message, or null when there is none or it was read before. Only the metadata
  // of a message by our own bot at the top of the channel counts, never what that message says.
  private jobIn(message: SlackChannelMessage, channelId: string, botUserId: string): FoundJob | null {
    const { ts, job: payload } = message
    if (payload === undefined || this.saved.some((r) => r.ts === ts && r.channelId === channelId)) return null
    if (message.user !== botUserId || message.subtype) return this.ignore(ts, 'not_our_bot')
    if (!message.isRoot) return this.ignore(ts, 'not_root')
    const { id, pointer } = parseJob(payload, ts)
    if (!id) return this.ignore(ts, 'malformed')
    return this.saved.some((r) => r.id === id) ? this.ignore(ts, 'known_id') : { id, pointer }
  }

  // Takes a job or refuses it.
  private async consider({ id, pointer }: FoundJob, ts: string, channelId: string, botUserId: string): Promise<void> {
    const sourceKeys = pointer ? sourceKeysOf(pointer) : []
    const isHopeless = this.triesOf(ts) >= READ_TRIES
    const read = !pointer ? 'malformed' : isHopeless ? 'source_unreadable' : await this.read(pointer, ts, sourceKeys, botUserId)
    const job = typeof read === 'string' ? null : read
    const reason = typeof read === 'string' ? read : null
    const record: SlackJobRecord = {
      id,
      ts,
      channelId,
      sourceKeys,
      paneStableId: randomUUID(),
      ticket: pointer?.ticket ?? null,
      merges: job?.merges ?? false,
      state: reason ? 'done' : 'accepting',
      at: this.host.now(),
      owed: null
    }
    // Another Crafterm may have answered it, or this one before its state file was lost.
    const isAnswered = !isHopeless && (await this.statuses(record)).length > 0
    if (isAnswered) record.state = 'done'
    else if (reason) record.owed = { state: 'failed', reason }
    this.saved.push(record)
    try {
      this.host.save()
    } catch (e) {
      this.saved = this.saved.filter((r) => r !== record)
      throw e
    }
    if (isAnswered) return this.log(record, 'ignored: already answered')
    if (reason || !job) return this.log(record, `failed: ${reason}`)
    const run: Run = {
      job,
      record,
      acceptedTs: null,
      isUnsure: false,
      start: null,
      askedAt: 0,
      isPreparing: false,
      preparedAt: 0,
      isOpened: null,
      openedAt: 0,
      hadTerminal: false
    }
    this.runs.set(id, run)
    await this.claim(run)
  }

  // The job with the owner's own words, or why it is refused.
  private async read(
    pointer: SlackJobPointer,
    jobTs: string,
    sourceKeys: string[],
    botUserId: string
  ): Promise<SlackJob | SlackJobReason> {
    if (this.saved.some((r) => r.sourceKeys.some((key) => sourceKeys.includes(key)))) return 'already_used'
    if (this.isExpired(pointer)) return 'expired'
    const job = await readJob(this.host.api, pointer, { jobTs, ownerId: this.host.config().ownerId, botUserId })
    if (typeof job === 'string') return job
    if (this.isTicketOpen(job)) return 'ticket_open'
    return isAtLimit(this.sessions(), this.others.sessions()) ? 'busy' : job
  }

  private isTicketOpen({ ticket }: SlackJobPointer): boolean {
    return ticket !== null && this.others.isTicketOpen(ticket)
  }

  // The sessions that jobs started: those on their way, and those in which Claude still runs.
  sessions(): SlackSessionCount {
    return { starting: this.runs.size, running: this.saved.filter((r) => this.isRunning(r)).length }
  }

  // Those of them that work on a ticket.
  panesOf(ticket: string): SlackTicketPanes {
    const records = this.saved.filter((r) => r.ticket === ticket)
    const ids = (some: SlackJobRecord[]): string[] => some.map((r) => r.paneStableId)
    return {
      starting: ids(records.filter((r) => this.runs.has(r.id))),
      running: ids(records.filter((r) => this.isRunning(r)))
    }
  }

  private isRunning({ state, paneStableId }: SlackJobRecord): boolean {
    return state === 'running' && this.host.terminal(paneStableId)?.foreground() === 'claude'
  }

  private isExpired(job: SlackJobPointer): boolean {
    return this.host.now() >= job.expiresAt * 1000
  }

  private ignore(ts: string, why: string): null {
    if (this.ignored.has(ts)) return null
    if (this.ignored.size >= IGNORED_MAX) this.ignored.clear()
    this.ignored.add(ts)
    console.info(`[slack] job message ignored: ${why}`)
    return null
  }

  // Records are needed for as long as their message is read, and to count running sessions.
  private forgetOld(): void {
    const isKept = ({ id, at, state, paneStableId }: SlackJobRecord): boolean =>
      this.host.now() - at < KEEP_MS || this.runs.has(id) || (state === 'running' && this.host.isConnected(paneStableId))
    this.saved = this.saved.filter(isKept)
    for (const [ts, { retryAt }] of this.troubles) if (this.host.now() - retryAt > KEEP_MS) this.troubles.delete(ts)
  }

  // ---- Starting ----

  private async claim(run: Run): Promise<void> {
    try {
      await this.accept(run)
    } catch (e) {
      if (!(e instanceof SlackError) || e.reason !== 'thread_not_found') throw e
      this.giveUp(run, 'its message was deleted')
    }
  }

  // Says "accepted" and goes on only when the thread shows ours as the first one. That also
  // decides between two Crafterms that read the same channel.
  private async accept(run: Run): Promise<void> {
    const { job, record } = run
    if (!run.acceptedTs) {
      if (this.stopIfRevoked(run)) return
      const [first] = await this.statuses(record)
      if (first && !run.isUnsure) return this.giveUp(run, 'taken by another Crafterm')
      if (this.isExpired(job)) return this.fail(run, 'expired')
      if (!first && this.postsLeft <= 0) return
      run.acceptedTs = first ? first.ts : await this.postAccepted(run)
    }
    const [first] = await this.statuses(record)
    if (first && first.ts !== run.acceptedTs) return this.giveUp(run, 'taken by another Crafterm')
    // Whoever hides our "accepted" for a while must not be able to start an old job later.
    if (this.isExpired(job)) return this.fail(run, 'expired')
    if (!first) throw new SlackError('slack_error', 'accepted_not_visible')
    if (this.host.isQuitting() || record.state !== 'accepting') return
    record.state = 'starting'
    this.host.save()
    this.log(record, 'accepted')
    this.ask(run)
  }

  private async postAccepted(run: Run): Promise<string> {
    try {
      const text = acceptedText(run.job.merges, this.host.isAnsweringPermissions())
      return await this.post(run.record, { state: 'accepted' }, text)
    } catch (e) {
      run.isUnsure ||= isUnsure(e)
      throw e
    }
  }

  private giveUp(run: Run, why: string): void {
    this.runs.delete(run.record.id)
    run.record.state = 'done'
    this.host.persist()
    this.log(run.record, `ignored: ${why}`)
  }

  private ask(run: Run): void {
    const { id, paneStableId } = run.record
    run.askedAt = this.host.now()
    try {
      const promptFile = this.deps.writePrompt(paneStableId, jobPrompt(run.job))
      run.start = { id, branch: run.job.branch, title: run.job.title, paneStableId, promptFile }
      this.deps.open(run.start)
    } catch {
      this.fail(run, 'claude_not_started')
    }
  }

  // The window has the job and names its projects. Returns where to create the worktree, once
  // per job, or null when nothing may be started. The titles of the window's work statuses come
  // along, so that the owner's text never has to leave main to be compared with them.
  async prepare(id: string, projectPaths: string[], statuses: SlackJobStatusTitle[] = []): Promise<SlackJobPlace | null> {
    const run = this.runs.get(id)
    if (!run || run.record.state !== 'starting' || run.isPreparing) return null
    run.isPreparing = true
    if (this.stopIfRevoked(run)) return null
    // A link may have started its ticket since the job was read.
    if (this.isTicketOpen(run.job)) {
      this.fail(run, 'ticket_open')
      return null
    }
    const place = await this.deps.place(run.job.repo, run.job.branch, projectPaths).catch(() => 'worktree_failed' as const)
    if (this.host.isQuitting() || this.runs.get(id) !== run || this.stopIfRevoked(run)) return null
    if (typeof place === 'string') {
      this.fail(run, place)
      return null
    }
    const isSame = await this.isStillAsked(run).catch(() => false)
    const isMerging = isSame && (await this.isStillMerging(run).catch(() => false))
    if (this.host.isQuitting() || this.runs.get(id) !== run || this.stopIfRevoked(run)) return null
    if (this.isExpired(run.job) || !isSame) {
      this.fail(run, isSame ? 'expired' : 'source_unreadable')
      return null
    }
    if (run.job.merges && !isMerging && !this.forbidMerge(run)) return null
    run.preparedAt = this.host.now()
    this.log(run.record, 'worktree requested')
    return { ...place, ...this.statusOf(run, statuses) }
  }

  private statusOf({ job, record }: Run, statuses: SlackJobStatusTitle[]): Pick<SlackJobPlace, 'statusId'> {
    const newestFirst = [...(job.confirmation ? [job.confirmation.request] : []), job.request]
    const status = namedStatus(newestFirst, statuses)
    this.log(record, `work status: ${status.kind}`)
    return status.kind === 'named' ? { statusId: status.id } : {}
  }

  // The owner wrote something else meanwhile: Claude gets a prompt without it.
  private forbidMerge(run: Run): boolean {
    const { record } = run
    run.job = { ...run.job, merges: false }
    record.merges = false
    this.host.persist()
    this.log(record, 'merge taken back')
    try {
      this.deps.removePrompt(record.paneStableId)
      this.deps.writePrompt(record.paneStableId, jobPrompt(run.job))
      return true
    } catch {
      this.fail(run, 'claude_not_started')
      return false
    }
  }

  // The owner may have deleted or changed the message since then.
  private async isStillAsked(run: Run): Promise<boolean> {
    return isUnchanged(this.host.api, run.job, await this.readerOf(run))
  }

  private async isStillMerging(run: Run): Promise<boolean> {
    return mayStillMerge(this.host.api, run.job, await this.readerOf(run))
  }

  private async readerOf({ job, record }: Run): Promise<SlackJobReader> {
    return { jobTs: record.ts, ownerId: job.ownerId, botUserId: await this.host.botId() }
  }

  // The settings may have changed since the job was read.
  private stopIfRevoked(run: Run): boolean {
    const isOwner = run.job.ownerId === this.host.config().ownerId
    if (this.isOn && isOwner) return false
    this.fail(run, this.isOn ? 'not_owner' : 'off')
    return true
  }

  // The window is done with the worktree and its setup, or could not create it.
  opened(id: string, isOk: boolean): void {
    const run = this.runs.get(id)
    if (!run?.preparedAt || run.isOpened !== null) return
    run.isOpened = isOk
    run.openedAt = this.host.now()
    this.log(run.record, isOk ? 'worktree created' : 'worktree not created')
  }

  // Connects the pane once Claude really runs in it, or gives up.
  private async watch(run: Run): Promise<void> {
    const now = this.host.now()
    if (!run.isPreparing) {
      if (this.stopIfRevoked(run)) return
      if (!run.start || now - run.askedAt > WINDOW_TIMEOUT_MS) return this.fail(run, 'worktree_failed')
      // The window may still be loading. It is answered once only, however often it is asked.
      return this.deps.open(run.start)
    }
    if (!run.preparedAt) return
    const { id, paneStableId, channelId, ts } = run.record
    const isOpen = this.host.terminal(paneStableId) !== null
    if (run.hadTerminal && !isOpen) return this.fail(run, 'claude_not_started')
    run.hadTerminal = isOpen
    const missing = isOpen ? await this.host.connect(paneStableId, { channelId, ts }) : 'no_claude'
    if (this.host.isQuitting() || this.runs.get(id) !== run) return
    if (!missing) return this.finish(run, 'running', { state: 'started', merges: run.job.merges })
    if (!NOT_YET.includes(missing)) return this.fail(run, 'connect_failed')
    if (run.isOpened === false) return this.fail(run, 'worktree_failed')
    const isLate = run.isOpened ? now - run.openedAt > CLAUDE_TIMEOUT_MS : now - run.preparedAt > START_TIMEOUT_MS
    if (isLate) this.fail(run, 'claude_not_started')
  }

  private fail(run: Run, reason: SlackJobReason): void {
    this.finish(run, 'done', { state: 'failed', reason })
  }

  // The prompt goes with the job: a shell that comes to it later finds none and starts no work.
  private finish(run: Run, state: 'running' | 'done', owed: SlackJobOutcome): void {
    const { record } = run
    this.runs.delete(record.id)
    this.deps.removePrompt(record.paneStableId)
    record.state = state
    record.owed = owed
    this.host.persist()
    this.log(record, owed.state === 'failed' ? `failed: ${owed.reason}` : owed.state)
    this.host.schedule()
  }

  // ---- Telling the thread ----

  // Posts the final status of each job, once: the thread is read first, because an earlier try
  // may have arrived although its answer was lost. A session that runs comes before refusals.
  private async tell(isAll = false): Promise<void> {
    const owing = this.saved.filter((r) => r.owed && !this.isWaiting(r.ts))
    const isRunning = ({ state }: SlackJobRecord): number => Number(state === 'running')
    owing.sort((a, b) => isRunning(b) - isRunning(a))
    for (const record of isAll ? owing : owing.slice(0, JOBS_PER_ROUND)) {
      if (this.host.isQuitting() || (!isAll && this.postsLeft <= 0)) return
      await this.alone(record.ts, () => this.tellOne(record))
      if (!record.owed || this.triesOf(record.ts) < TELL_TRIES) continue
      record.owed = null
      this.host.persist()
      this.log(record, 'not told')
    }
  }

  private async tellOne(record: SlackJobRecord): Promise<void> {
    const { owed } = record
    if (!owed) return
    try {
      const isTold = (await this.statuses(record)).some((s) => s.state !== 'accepted')
      if (!isTold) await this.post(record, owed, finalText(owed))
    } catch (e) {
      // A deleted job needs no answer.
      if (!(e instanceof SlackError) || e.reason !== 'thread_not_found') throw e
    }
    record.owed = null
    this.host.persist()
  }

  // The statuses of a job in its thread, oldest first.
  private async statuses({ id, ts, channelId }: SlackJobRecord): Promise<{ ts: string; state: string }[]> {
    const botUserId = await this.host.botId()
    const messages = await this.host.api.replies(channelId, ts, ts)
    return messages
      .flatMap(({ ts: at, user, status }) => (user === botUserId && status?.id === id ? [{ ts: at, state: status.state }] : []))
      .sort((a, b) => (isNewerTs(a.ts, b.ts) ? 1 : -1))
  }

  private async post({ id, ts, channelId }: SlackJobRecord, status: SlackJobStatus, text: string): Promise<string> {
    this.postsLeft--
    await this.host.spacePost()
    return this.host.api.postJobStatus(channelId, ts, { id, status, text })
  }

  private log({ id }: SlackJobRecord, step: string): void {
    console.info(`[slack] job ${id} ${step}`)
  }
}
