import { statSync } from 'fs'
import { open, readdir, stat } from 'fs/promises'
import { basename, join } from 'path'
import type { PaneTerminal } from '@core/services/terminal.manager/terminal.manager.types'
import { isUnsure, SlackError, type SlackApi } from './slack-api.service'
import { SlackJobs, type SlackJobDeps } from './slack-job.service'
import { PermissionDesk, type PermissionCall } from './slack-permission.service'
import { parsePermissionPrompt } from './slack-permission.utils'
import { isChannelId, isMemberId, loadSlackState, saveSlackState } from './slack-store.service'
import { escapeSlack, isNewerTs, oneLine, ownerReplies, toPrompt, toSlackParts } from './slack-text.utils'
import {
  applyEntry,
  completeLines,
  formatQuestion,
  hasOpenMenu,
  newTranscriptState,
  parseEntry,
  sessionPhase,
  wasIdleAt,
  type SessionPhase,
  type TranscriptState
} from './slack-transcript.utils'
import type {
  SlackConfig,
  SlackConnection,
  SlackFailure,
  SlackFailureReason,
  SlackJobPlace,
  SlackJobStatusTitle,
  SlackOtherSessions,
  SlackResult,
  SlackSessionCount,
  SlackSettingsResult,
  SlackStatus,
  SlackThread,
  SlackTicketPanes
} from './slack.types'

const TICK_MS = 3_000
// Slack allows about 50 conversations.replies calls a minute for all threads together.
const POLL_SPACING_MS = 1_500
const QUIET_AFTER_MS = 10 * 60_000
const QUIET_POLL_MS = 10_000
const POST_SPACING_MS = 1_000
const BACKOFF_MS = 5_000
const BACKOFF_MAX_MS = 5 * 60_000
const NOTIFY_AFTER = 3 // a short network drop or rate limit is not worth a card
const SETTLE_MS = 5_000 // Claude may still draw its start screen this long
const DISMISS_TIMEOUT_MS = 5_000
const DISMISS_CHECK_MS = 250
const SUBMIT_DELAY_MS = 200
const TURN_START_MS = 20_000
const PRIME_BYTES = 1024 * 1024
const HOLD_REPEAT_MS = 60_000
const HANDLED_MAX = 500
const DAY_MS = 24 * 60 * 60_000
const EXPIRE_MS = 7 * DAY_MS

// A key or two pressed in one of Claude's dialogs (1, 2, y, n) looks like the start of a
// draft but is none. Any other unsent text holds a reply back: pasted behind a "!" it would
// even run as a shell command.
const DIALOG_KEYS = /^[\dyn]{0,8}$/i

// Dialogs with a flow of their own: a permission hook runs for them too.
const OWN_DIALOGS = ['AskUserQuestion', 'ExitPlanMode']

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'

const PERMISSION_TEXT = 'Claude is waiting for a permission on the Mac.'
const NO_TEXT = 'Not delivered: the message has no text. Files and pictures are not passed on to Claude.'
const CHANGED_TEXT = 'Not sent: the prompt was changed on the Mac. The text may still be there.'
const CONNECT_FAILED_TEXT = 'Connecting failed. Replies here do not reach Claude.'

// Why a reply is not typed yet. The thread is told, because some of these end only when
// somebody does something on the Mac.
type HoldReason = 'busy' | 'permission' | 'question' | 'agent' | 'draft' | 'menu' | 'session'

const HOLD_TEXT: Record<HoldReason, string> = {
  busy: 'Claude is still working. If it already stopped on the Mac, send a prompt there.',
  permission: 'a permission prompt or a running tool has to finish first.',
  question: 'the open question could not be closed from here. Answer it on the Mac.',
  agent:
    'a background agent has an open tool call and may ask for a permission. It goes on when that call ends. If the agent was stopped, restart Crafterm.',
  draft: 'the prompt on the Mac may hold unsent text. Send it, or clear it with Ctrl-C while Claude is idle.',
  menu: 'a menu or an editor may be open in the terminal. Send any prompt on the Mac to go on.',
  session: 'Claude is starting, or another Claude session was started in this terminal. Send a prompt on the Mac to go on.'
}

// The reasons that concern every connection alike, so they are reported once for all.
const SHARED_REASONS: SlackFailureReason[] = ['network', 'rate_limited', 'invalid_auth', 'not_configured', 'storage']

type EndReason = 'user' | 'closed' | 'session_ended' | 'session_changed' | 'transcript_gone' | 'expired' | 'thread_gone'

const CLOSING_TEXT: Record<Exclude<EndReason, 'thread_gone'>, string> = {
  user: 'Disconnected from Slack. Replies here no longer reach Claude.',
  closed: 'The session was closed on the Mac. Replies here no longer reach Claude.',
  session_ended: 'The Claude session ended. Replies here no longer reach Claude.',
  session_changed: 'The terminal moved to another Claude session. Replies here no longer reach Claude.',
  transcript_gone: 'The log of this Claude session was deleted. Replies here no longer reach Claude.',
  expired: 'This session was not open for a week. Replies here no longer reach Claude.'
}
const QUIT_TEXT = 'Crafterm was closed on the Mac. This thread goes on when the session is open again.'

export interface SlackServiceDeps {
  statePath: () => string
  api: SlackApi
  hasToken: () => boolean
  terminal: (paneStableId: string) => PaneTerminal | null
  // The session id the SessionStart hook recorded for the pane, and when.
  session: (paneStableId: string) => { id: string; at: number } | null
  transcriptPath: (sessionId: string) => string | null
  // Whether a session runs in a terminal of its own; null while its transcript cannot tell.
  isInteractive: (sessionId: string) => boolean | null
  waitingSince: (paneStableId: string) => number | null // when the waiting hook last marked it
  isShuttingDown: () => boolean
  jobs: SlackJobDeps
  onChange: (status: SlackStatus) => void
  onFailure: (failure: SlackFailure) => void
  now: () => number
  sleep: (ms: number) => Promise<void>
}

interface OutgoingText {
  id: string
  parts: string[]
  end: number // transcript offset once every part is posted
}

interface WaitingReply {
  ts: string
  user: string
  prompt: string
}

interface Pasted {
  ts: string
  prompt: string
  at: number
  revision: number // of the prompt, right after the paste
}

interface AgentFile {
  mtimeMs: number
  size: number
  hasOpenCall: boolean
}

// A connection plus what is only known while the app runs.
interface Live {
  conn: SlackConnection
  isClosed: boolean
  path: string | null
  aliveSince: number // 0 until Claude was seen in the pane in this run
  sessionAt: number // when the hook recorded the session; keys from before went to the shell
  readOffset: number
  transcript: TranscriptState
  outbox: OutgoingText[]
  polledTs: string
  inbox: WaitingReply[]
  nextPollAt: number
  lastActivityAt: number
  failures: number
  retryAt: number
  turnDueUntil: number // a reply was typed; its turn has not shown up in the transcript yet
  dismissedId: string | null // the question Escape was sent for
  pasted: Pasted | null // a reply in the prompt, not submitted yet
  // One the Mac changed or sent. The transcript has until `until` to show that it was sent.
  changed: (Pasted & { until: number }) | null
  hadTerminal: boolean // the pane was open in this run
  agents: Map<string, AgentFile>
  notes: { id: string; text: string }[] // what the thread has to be told about single replies
  hold: { reason: HoldReason; since: number } | null
  desk: PermissionDesk
}

// Connects Claude sessions to Slack threads. One loop serves every connection: it reads new
// transcript lines, posts what Claude said, polls the threads, and types the owner's replies
// into the pane. No Electron here: slack.main.ts wires the real terminal, files and IPC.
export class SlackService {
  private config: SlackConfig = { channelId: '', ownerId: '' }
  private readonly lives = new Map<string, Live>()
  private readonly connecting = new Map<string, Promise<SlackResult>>()
  private isTokenLeaving = false
  private readonly reported = new Set<string>()
  private botUserId: string | null = null
  private pausedUntil = 0
  private lastPostAt = 0
  private timer: NodeJS.Timeout | null = null
  private isStopped = false
  private isUnsaved = false
  private isAnsweringPermissions = false
  private readonly jobs: SlackJobs

  constructor(private readonly deps: SlackServiceDeps) {
    this.jobs = new SlackJobs(
      {
        api: deps.api,
        config: () => this.config,
        isReady: () => this.status().isReady && !this.isTokenLeaving,
        isAnsweringPermissions: () => this.isAnsweringPermissions,
        isQuitting: () => this.isQuitting(),
        botId: () => this.botId(),
        now: deps.now,
        pausedUntil: () => this.pausedUntil,
        spacePost: () => this.spacePost(),
        save: () => this.save(),
        persist: () => this.persist(),
        schedule: () => this.schedule(),
        terminal: deps.terminal,
        isConnected: (paneStableId) => this.lives.has(paneStableId),
        connect: (paneStableId, thread) => this.joinThread(paneStableId, thread),
        onFailure: (e, failures) => this.jobsFailed(e, failures),
        onRecovered: () => this.clearReports('')
      },
      deps.jobs
    )
  }

  // Loads the saved connections. Each one stays asleep until its pane runs the same Claude
  // session again; a pane that is not restored yet is not a pane that is gone.
  start(): void {
    const saved = loadSlackState(this.deps.statePath())
    this.config = saved.config
    this.isAnsweringPermissions = saved.isAnsweringPermissions
    for (const conn of saved.connections) this.lives.set(conn.paneStableId, this.newLive(conn))
    this.jobs.load(saved.isStartingJobs, saved.jobs)
    this.schedule()
  }

  // The app quits: stop, keep the connections for the next start, and say so in each thread
  // as far as there is time. Safe to call on every before-quit pass.
  dispose(): void {
    if (this.isStopped) return
    this.isStopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const live of this.lives.values()) live.desk.closeAll()
    if (this.lives.size || this.isUnsaved) this.persist()
    for (const live of this.lives.values()) if (live.aliveSince) void this.postClosing(live, QUIT_TEXT)
  }

  status(): SlackStatus {
    const hasToken = this.deps.hasToken()
    return {
      ...this.config,
      hasToken,
      isReady: hasToken && this.config.channelId !== '' && this.config.ownerId !== '',
      isAnsweringPermissions: this.isAnsweringPermissions,
      isStartingJobs: this.jobs.isOn,
      connectedPaneIds: [...this.lives.keys()],
      pausedPaneIds: [...this.lives].flatMap(([id, live]) => (live.aliveSince ? [] : [id]))
    }
  }

  configure(config: SlackConfig): SlackSettingsResult {
    const channelId = String(config.channelId).trim()
    const ownerId = String(config.ownerId).trim()
    if (channelId && !isChannelId(channelId)) return { ok: false, error: 'invalid_channel' }
    if (ownerId && !isMemberId(ownerId)) return { ok: false, error: 'invalid_owner' }
    const previous = this.config
    this.config = { channelId, ownerId }
    try {
      this.save()
    } catch {
      this.config = previous
      return { ok: false, error: 'not_stored' }
    }
    this.jobs.retryNow()
    this.schedule()
    this.deps.onChange(this.status())
    return { ok: true }
  }

  // Turns answering permission prompts from the threads on or off. Off holds whatever the disk
  // says; on is refused when it cannot be saved.
  setPermissionAnswers(isOn: boolean): boolean {
    if (this.isAnsweringPermissions === isOn) return true
    this.isAnsweringPermissions = isOn
    if (isOn) {
      try {
        this.save()
      } catch {
        this.isAnsweringPermissions = false
        return false
      }
    } else {
      for (const live of this.lives.values()) live.desk.closeAll()
      this.persist()
      this.schedule()
    }
    this.deps.onChange(this.status())
    return true
  }

  // Turns starting sessions for @pianopal's jobs on or off. Off holds whatever the disk says; a
  // session that is already being opened still gets its thread.
  setJobStarts(isOn: boolean): boolean {
    if (this.jobs.isOn === isOn) return true
    this.jobs.isOn = isOn
    if (isOn) {
      try {
        this.save()
      } catch {
        this.jobs.isOn = false
        return false
      }
      this.jobs.retryNow()
    } else {
      this.persist()
    }
    this.schedule()
    this.deps.onChange(this.status())
    return true
  }

  // The window's two answers about a job it was asked to open.
  prepareJob(id: string, projectPaths: string[], statuses: SlackJobStatusTitle[] = []): Promise<SlackJobPlace | null> {
    return this.jobs.prepare(id, projectPaths, statuses)
  }

  jobOpened(id: string, isOk: boolean): void {
    this.jobs.opened(id, isOk)
  }

  jobSessions(): SlackSessionCount {
    return this.jobs.sessions()
  }

  jobPanes(ticket: string): SlackTicketPanes {
    return this.jobs.panesOf(ticket)
  }

  // Jobs share their limits, and their tickets, with these sessions.
  heed(others: SlackOtherSessions): void {
    this.jobs.others = others
  }

  // A permission dialog opened in some pane. Only one of a connected session is asked about in
  // its thread; for every other one the hook is let go at once.
  permissionAsked(call: PermissionCall): void {
    const ignored = this.askInThread(call)
    if (!ignored) return
    call.close()
    console.info(`[slack] permission request ignored: ${ignored}`)
  }

  private askInThread(call: PermissionCall): string | null {
    if (!this.isAnsweringPermissions) return 'off'
    const live = this.lives.get(call.paneStableId)
    if (!live?.aliveSince) return 'not_connected'
    const prompt = parsePermissionPrompt(call.payload)
    if (!prompt) return 'malformed'
    if (OWN_DIALOGS.includes(prompt.toolName)) return 'own_dialog'
    if (prompt.sessionId !== live.conn.sessionId) return 'other_session'
    if (!this.canType(live)) return 'not_ours'
    const now = this.deps.now()
    live.desk.open(call, prompt, now)
    // The owner may answer at once, also in a thread that was quiet.
    live.lastActivityAt = now
    live.nextPollAt = 0
    return null
  }

  // Another token can belong to another bot, and what failed before may work now.
  tokenChanged(): void {
    this.botUserId = null
    this.reported.clear()
    this.pausedUntil = 0
    for (const live of this.lives.values()) live.retryAt = 0
    this.jobs.retryNow()
    this.schedule()
    this.deps.onChange(this.status())
  }

  // Ends every connection before `remove` takes the token away, because the closing lines
  // still need it. A connect in progress is waited for, and no new one starts meanwhile.
  async withoutConnections<T>(remove: () => T): Promise<T> {
    this.isTokenLeaving = true
    try {
      await this.jobs.stop()
      await Promise.all(this.connecting.values())
      await Promise.all([...this.lives.values()].map((live) => this.end(live, 'user')))
      return remove()
    } finally {
      this.isTokenLeaving = false
    }
  }

  async test(): Promise<SlackResult> {
    if (!this.status().isReady) return { ok: false, reason: 'not_configured' }
    try {
      this.botUserId = (await this.deps.api.authTest()).userId
      await this.deps.api.checkChannel(this.config.channelId)
      return { ok: true }
    } catch (e) {
      return { ok: false, reason: this.logFailure('test', e).reason }
    }
  }

  async connect(paneStableId: string, title: string): Promise<SlackResult> {
    if (this.lives.has(paneStableId)) return { ok: true }
    if (this.isTokenLeaving) return { ok: false, reason: 'not_configured' }
    const pending = this.connecting.get(paneStableId) ?? this.startConnect(paneStableId, title)
    this.connecting.set(paneStableId, pending)
    return pending
  }

  private async startConnect(paneStableId: string, title: string): Promise<SlackResult> {
    try {
      const reason = await this.openSession(paneStableId, (path) => this.newThread(path, title))
      if (reason) console.warn(`[slack] connect failed: ${reason}`)
      return reason ? { ok: false, reason } : { ok: true }
    } catch (e) {
      return { ok: false, reason: this.logFailure('connect', e).reason }
    } finally {
      this.connecting.delete(paneStableId)
    }
  }

  // Connects a session started for a job to the thread of that job. The whole session belongs to
  // it, so nothing Claude said before this is left out.
  private async joinThread(paneStableId: string, thread: SlackThread): Promise<SlackFailureReason | null> {
    if (this.lives.has(paneStableId)) return null
    if (this.isTokenLeaving) return 'not_configured'
    const joining = this.openSession(paneStableId, async () => ({ ...thread, offset: 0 })).then(
      (reason): SlackResult => (reason ? { ok: false, reason } : { ok: true }),
      (e: unknown): SlackResult => ({ ok: false, reason: this.logFailure('connect', e).reason })
    )
    this.connecting.set(paneStableId, joining)
    try {
      const result = await joining
      return result.ok ? null : result.reason
    } finally {
      this.connecting.delete(paneStableId)
    }
  }

  async disconnect(paneStableId: string): Promise<void> {
    const live = this.lives.get(paneStableId)
    if (live) await this.end(live, 'user')
  }

  // The transcript of the session that runs in a pane, connected or not.
  transcriptOf(paneStableId: string): string | null {
    const live = this.lives.get(paneStableId)
    if (live?.aliveSince && this.ownership(live) === 'ours') return live.path
    const record = this.recordedSession(paneStableId)
    return record && this.deps.isInteractive(record.id) !== false ? this.deps.transcriptPath(record.id) : null
  }

  // Whether the thread of a pane has everything it is owed, and Claude every reply that was read
  // there. True for a pane without a thread.
  isSettled(paneStableId: string): boolean {
    if (this.connecting.has(paneStableId) || this.jobs.isUnfinished(paneStableId)) return false
    const live = this.lives.get(paneStableId)
    if (!live) return true
    if (!live.aliveSince || !live.path || this.deps.now() < live.turnDueUntil) return false
    if (live.outbox.length || live.notes.length || live.desk.owesPost()) return false
    if (live.inbox.length || live.pasted || live.changed) return false
    return live.readOffset >= (statSync(live.path, { throwIfNoEntry: false })?.size ?? 0)
  }

  // The user had the session closed in Crafterm. The connection is gone at once; only its last
  // line is still on the way.
  async sessionClosed(paneStableId: string): Promise<void> {
    const live = this.lives.get(paneStableId)
    if (live) await this.end(live, 'closed')
  }

  // One round over all connections. Rounds never overlap: the next is planned after this one.
  async tick(): Promise<void> {
    if (this.isUnsaved) this.persist()
    if (this.isQuitting()) return
    // The connected sessions first: jobs share Slack's limits with them.
    for (const live of [...this.lives.values()]) {
      if (this.isQuitting()) return
      try {
        await this.step(live)
      } catch (e) {
        this.logFailure('step', e)
      }
    }
    await this.jobs.tick()
  }

  private isQuitting(): boolean {
    return this.isStopped || this.deps.isShuttingDown()
  }

  private schedule(): void {
    if (this.timer || this.isStopped || (!this.lives.size && !this.isUnsaved && !this.jobs.isActive())) return
    this.timer = setTimeout(() => {
      void this.tick().finally(() => {
        this.timer = null
        this.schedule()
      })
    }, TICK_MS)
  }

  private newLive(conn: SlackConnection): Live {
    return {
      conn,
      isClosed: false,
      path: null,
      aliveSince: 0,
      sessionAt: 0,
      readOffset: conn.offset,
      transcript: newTranscriptState(),
      outbox: [],
      polledTs: conn.lastSeenTs,
      inbox: [],
      nextPollAt: 0,
      lastActivityAt: this.deps.now(),
      failures: 0,
      retryAt: 0,
      turnDueUntil: 0,
      dismissedId: null,
      pasted: null,
      changed: null,
      hadTerminal: false,
      agents: new Map(),
      notes: [],
      hold: null,
      desk: new PermissionDesk(conn)
    }
  }

  // Throws when the file cannot be written: nothing may be posted or typed that a restart
  // would repeat.
  private save(): void {
    for (const live of this.lives.values()) if (live.aliveSince) live.conn.aliveAt = this.deps.now()
    try {
      saveSlackState(this.deps.statePath(), {
        config: this.config,
        isAnsweringPermissions: this.isAnsweringPermissions,
        isStartingJobs: this.jobs.isOn,
        connections: [...this.lives.values()].map((live) => live.conn),
        jobs: this.jobs.records()
      })
      this.isUnsaved = false
    } catch {
      throw new SlackError('storage')
    }
  }

  // For changes that hold whatever the disk says, such as a disconnect: tried again each round.
  private persist(): void {
    try {
      this.save()
    } catch (e) {
      if (!this.isUnsaved) this.logFailure('save', e)
      this.isUnsaved = true
    }
  }

  // ---- Connecting and ending ----

  // Why a pane may be typed into. Text written to a plain shell would run as a command, so
  // three facts must hold together, and a missing one means "no":
  // 1. The process in the pty's foreground is `claude`. The kernel answers this
  //    (tcgetpgrp on the pty), synchronously, right before each write. Once Claude exits,
  //    crashes or is suspended, the shell takes the foreground back and the name changes. The
  //    waiting files and the transcript cannot tell: both survive a killed Claude.
  // 2. The SessionStart hook recorded this very session for the pane...
  // 3. ...after the pane's shell started. An older record is left over from the last run.
  private hasClaude(paneStableId: string): boolean {
    return this.deps.terminal(paneStableId)?.foreground() === 'claude'
  }

  // The id the hook recorded since the pane's shell started.
  private recordedSession(paneStableId: string): { id: string; at: number } | null {
    const terminal = this.deps.terminal(paneStableId)
    const session = this.deps.session(paneStableId)
    return terminal && session && session.at >= terminal.startedAt ? session : null
  }

  // Whether the pane still runs the connected session. A `claude -p` in a tool call inherits
  // the pane's environment, so the hook records its id over the real one. That run is known
  // by its transcript; and ours goes on after it, which it would not after a /clear.
  private ownership(live: Live): 'ours' | 'other' | 'unclear' {
    const record = this.recordedSession(live.conn.paneStableId)
    if (!record) return 'unclear'
    if (record.id === live.conn.sessionId) return 'ours'
    if (this.deps.isInteractive(record.id)) return 'other'
    return live.aliveSince && live.transcript.lastAt > record.at ? 'ours' : 'unclear'
  }

  // Opens a thread of its own for a session. Everything before the returned byte is earlier
  // history and is never posted.
  private async newThread(path: string, title: string): Promise<SlackThread & { offset: number }> {
    const { channelId } = this.config
    const offset = await lastLineEnd(path)
    await this.botId()
    const name = oneLine(title, 80) || basename(path, '.jsonl')
    const [root] = toSlackParts(`Claude session "${name}" is connected. Its owner can reply in this thread.`)
    const key = `connect:${basename(path, '.jsonl')}:${this.deps.now()}`
    return { channelId, ts: await this.deps.api.post(channelId, root, { key }), offset }
  }

  // Connects the pane's session to the thread that `thread` provides once the pane is fit for it.
  private async openSession(
    paneStableId: string,
    thread: (path: string) => Promise<SlackThread & { offset: number }>
  ): Promise<SlackFailureReason | null> {
    if (!this.status().isReady) return 'not_configured'
    if (!this.hasClaude(paneStableId)) return 'no_claude'
    const sessionId = this.recordedSession(paneStableId)?.id
    if (!sessionId) return 'no_session'
    const path = this.deps.transcriptPath(sessionId)
    if (!path) return 'no_transcript'
    if (!this.deps.isInteractive(sessionId)) return 'nested_session'

    const { channelId, ts: threadTs, offset } = await thread(path)

    const live = this.newLive({
      paneStableId,
      sessionId,
      channelId,
      threadTs,
      lastSeenTs: threadTs,
      offset,
      lastPostedKey: null,
      inflightKey: null,
      questionId: null,
      permissionId: null,
      queuedTs: null,
      toldHolds: [],
      permissionRequests: [],
      permissionCount: 0,
      handledTs: [],
      aliveAt: this.deps.now()
    })
    try {
      await this.wake(live, path)
      this.lives.set(paneStableId, live)
      this.save()
    } catch (e) {
      this.lives.delete(paneStableId)
      await this.postClosing(live, CONNECT_FAILED_TEXT)
      throw e
    }
    console.info('[slack] connected')
    this.deps.onChange(this.status())
    this.schedule()
    return null
  }

  private async wake(live: Live, path: string): Promise<void> {
    live.path = path
    live.hadTerminal = true
    live.sessionAt = this.recordedSession(live.conn.paneStableId)?.at ?? 0
    await this.prime(live, path)
    live.aliveSince = this.deps.now()
  }

  private async end(live: Live, reason: EndReason): Promise<void> {
    if (live.isClosed) return
    live.isClosed = true
    live.desk.closeAll()
    this.lives.delete(live.conn.paneStableId)
    this.forgetReports(live.conn.paneStableId)
    this.persist()
    console.info(`[slack] disconnected: ${reason}`)
    this.deps.onChange(this.status())
    if (reason !== 'thread_gone') await this.postClosing(live, CLOSING_TEXT[reason])
  }

  private async postClosing(live: Live, text: string): Promise<void> {
    const { channelId, threadTs } = live.conn
    try {
      await this.deps.api.post(channelId, text, { threadTs, key: `closing:${this.deps.now()}` })
    } catch (e) {
      this.logFailure('closing', e)
    }
  }

  // ---- One round for one connection ----

  private async step(live: Live): Promise<void> {
    if (live.isClosed || !(await this.isAwake(live))) return

    const canCall = this.deps.now() >= Math.max(live.retryAt, this.pausedUntil)
    const isPolled = canCall && (await this.attempt(live, 'poll', () => this.poll(live)))
    await this.refresh(live)
    const isDelivered = await this.attempt(live, 'deliver', () => this.deliver(live))
    if (!isPolled || live.isClosed) return
    if ((await this.attempt(live, 'post', () => this.flush(live))) && isDelivered) this.recovered(live)
  }

  // Follows the pane: wakes a saved connection once its session is open again, and ends one
  // whose session, pane or transcript is gone. False when there is nothing to do this round.
  private async isAwake(live: Live): Promise<boolean> {
    const { conn } = live
    const isOpen = this.deps.terminal(conn.paneStableId) !== null
    if (!this.hasClaude(conn.paneStableId)) {
      // A pane closed before Claude was back in it counts too; one not restored yet does not.
      if (live.aliveSince || (live.hadTerminal && !isOpen)) await this.end(live, 'session_ended')
      else if (this.deps.now() - conn.aliveAt > EXPIRE_MS) await this.end(live, 'expired')
      live.hadTerminal ||= isOpen
      return false
    }
    live.hadTerminal = true
    const ownership = this.ownership(live)
    if (ownership === 'other') {
      await this.end(live, 'session_changed')
      return false
    }
    if (!live.aliveSince) {
      const path = ownership === 'ours' ? this.deps.transcriptPath(conn.sessionId) : null
      if (!path) return false
      await this.wake(live, path)
      this.deps.onChange(this.status())
    }
    if (!live.path || !(await stat(live.path).catch(() => null))) {
      this.report(live.conn.paneStableId, 'transcript_gone')
      await this.end(live, 'transcript_gone')
      return false
    }
    if (this.deps.now() - conn.aliveAt > DAY_MS) this.persist()
    return true
  }

  // Runs one Slack step. A failure is reported and delays this connection's next call.
  private async attempt(live: Live, step: string, run: () => Promise<void>): Promise<boolean> {
    try {
      await run()
      return true
    } catch (e) {
      if (live.isClosed) return false
      const { reason, retryAfterMs } = this.logFailure(step, e)
      if (reason === 'thread_not_found') {
        this.report(live.conn.paneStableId, reason)
        await this.end(live, 'thread_gone')
        return false
      }
      const now = this.deps.now()
      live.failures++
      live.retryAt = now + Math.min(BACKOFF_MS * 2 ** (live.failures - 1), BACKOFF_MAX_MS)
      if (reason === 'rate_limited') this.pausedUntil = now + retryAfterMs
      const isTransient = reason === 'network' || reason === 'rate_limited'
      if (!isTransient || live.failures >= NOTIFY_AFTER) this.report(live.conn.paneStableId, reason)
      return false
    }
  }

  private failureKey(paneStableId: string, reason: SlackFailureReason): string {
    return SHARED_REASONS.includes(reason) ? reason : `${paneStableId}:${reason}`
  }

  // Each failure reaches the user once, until a later round works again.
  private report(paneStableId: string, reason: SlackFailureReason): void {
    const key = this.failureKey(paneStableId, reason)
    if (this.reported.has(key)) return
    this.reported.add(key)
    this.deps.onFailure({ paneStableId, reason })
  }

  // A failure while reading or answering jobs. It belongs to no pane.
  private jobsFailed(e: unknown, failures: number): void {
    const { reason, retryAfterMs } = this.logFailure('jobs', e)
    if (reason === 'rate_limited') this.pausedUntil = this.deps.now() + retryAfterMs
    const isTransient = reason === 'network' || reason === 'rate_limited'
    if (reason !== 'thread_not_found' && (!isTransient || failures >= NOTIFY_AFTER)) this.report('', reason)
  }

  private recovered(live: Live): void {
    if (!live.failures) return
    live.failures = 0
    this.clearReports(live.conn.paneStableId)
  }

  private clearReports(paneStableId: string): void {
    this.forgetReports(paneStableId)
    for (const reason of SHARED_REASONS) this.reported.delete(reason)
  }

  private forgetReports(paneStableId: string): void {
    for (const key of [...this.reported]) {
      if (key.startsWith(`${paneStableId}:`)) this.reported.delete(key)
    }
  }

  // Logs the step with a finite reason and Slack's error code, never a message or a token.
  private logFailure(step: string, e: unknown): SlackError {
    const error = e instanceof SlackError ? e : new SlackError('slack_error', 'internal')
    console.warn(`[slack] ${step} failed: ${error.reason} (${error.code})`)
    return error
  }

  private async botId(): Promise<string> {
    this.botUserId ??= (await this.deps.api.authTest()).userId
    return this.botUserId
  }

  // ---- Transcript ----

  // Learns the session's phase from the lines before the read position, posting none of them.
  private async prime(live: Live, path: string): Promise<void> {
    const { size } = await stat(path)
    // A shorter file is not the one the saved position belongs to: start at its end.
    if (live.readOffset > size) live.readOffset = live.conn.offset = await lastLineEnd(path)
    live.transcript = await readState(path, live.readOffset)
    live.transcript.lead = null
  }

  // Reads the lines written since the last read and queues their text for posting.
  private async refresh(live: Live): Promise<void> {
    if (!live.path) return
    const { size } = await stat(live.path)
    if (size <= live.readOffset) return
    const chunk = await readRange(live.path, live.readOffset, size)
    for (const { line, end } of completeLines(chunk, live.readOffset)) {
      live.readOffset = end
      const entry = parseEntry(line)
      if (!entry) continue
      if (entry.kind === 'user') live.turnDueUntil = 0
      const text = applyEntry(live.transcript, entry)
      if (text && entry.kind === 'assistant') live.outbox.push({ id: entry.id, parts: toSlackParts(text), end })
    }
  }

  // ---- To Slack ----

  private async flush(live: Live): Promise<void> {
    const { conn } = live
    while (live.outbox.length && !live.isClosed) {
      const item = live.outbox[0]
      await this.postParts(live, item.id, item.parts, () => {
        conn.offset = item.end
      })
      if (live.isClosed) return
      live.outbox.shift()
    }
    const phase = sessionPhase(live.transcript)
    if (phase.kind === 'question' && conn.questionId !== phase.id) {
      const text = [phase.lead, formatQuestion(phase.input)].filter(Boolean).join('\n\n')
      await this.postParts(live, `question:${phase.id}`, toSlackParts(text), () => {
        conn.questionId = phase.id
      })
    }
    // A pending tool call is either running or waiting for a permission. Only the waiting
    // hook tells, when it marked the pane after the call was made. A request below says more.
    if (phase.kind === 'tool' && conn.permissionId !== phase.id && !live.desk.hasRequestSince(phase.at)) {
      if ((this.deps.waitingSince(conn.paneStableId) ?? 0) >= Math.max(phase.at, 1)) {
        await this.postParts(live, `permission:${phase.id}`, [PERMISSION_TEXT], () => {
          conn.permissionId = phase.id
        })
      }
    }
    for (let post = live.desk.nextPost(); post; post = live.desk.nextPost()) {
      await this.postParts(live, post.id, [post.text], post.onDone)
      if (live.isClosed) return
    }
    for (let note = live.notes[0]; note; note = live.notes[0]) {
      await this.postParts(live, note.id, [note.text], () => live.notes.shift())
      if (live.isClosed) return
    }
    await this.explainHold(live)
  }

  // Says once that a reply waits and why, and again only when another reason lasts.
  private async explainHold(live: Live): Promise<void> {
    const { conn, hold } = live
    const newestTs = live.inbox.at(-1)?.ts ?? live.pasted?.ts
    if (!newestTs || !hold) return
    // The reply was already told that a request is open, and how to answer it.
    if (hold.reason === 'permission' && live.desk.hasOpen()) return
    const isNew = isNewerTs(newestTs, conn.queuedTs ?? '0')
    const told = isNew ? [] : conn.toldHolds
    if (told.includes(hold.reason) || (!isNew && this.deps.now() - hold.since < HOLD_REPEAT_MS)) return
    await this.postParts(live, `queued:${newestTs}:${hold.reason}`, [`Queued: ${HOLD_TEXT[hold.reason]}`], () => {
      conn.queuedTs = newestTs
      conn.toldHolds = [...told, hold.reason]
    })
  }

  // Posts the parts of one message in order, each exactly once. The key of every part is
  // saved before it is sent and again once Slack has it. `onDone` is saved with the last part.
  private async postParts(live: Live, id: string, parts: string[], onDone: () => void): Promise<void> {
    const { conn } = live
    for (const [i, text] of parts.entries()) {
      const key = `${id}/${i}`
      const isLast = i === parts.length - 1
      if (isPosted(conn.lastPostedKey, id, i)) {
        if (isLast) {
          onDone()
          this.save()
        }
        continue
      }
      if (conn.inflightKey !== key || !(await this.deps.api.hasMessage(conn.channelId, conn.threadTs, key))) {
        if (live.isClosed) return
        conn.inflightKey = key
        this.save()
        await this.postSpaced(live, key, text)
      }
      conn.inflightKey = null
      conn.lastPostedKey = key
      live.lastActivityAt = this.deps.now()
      if (isLast) onDone()
      this.save()
      if (live.isClosed) return
    }
  }

  // Slack takes about one message a second, whoever sends it.
  private async spacePost(): Promise<void> {
    const wait = this.lastPostAt + POST_SPACING_MS - this.deps.now()
    if (wait > 0) await this.deps.sleep(wait)
    this.lastPostAt = this.deps.now()
  }

  private async postSpaced(live: Live, key: string, text: string): Promise<void> {
    const { conn } = live
    await this.spacePost()
    try {
      await this.deps.api.post(conn.channelId, text, { threadTs: conn.threadTs, key })
    } catch (e) {
      // Keep the key when the message may be there all the same: the next try looks first.
      if (e instanceof SlackError && !isUnsure(e)) {
        conn.inflightKey = null
        this.save()
      }
      throw e
    }
  }

  // ---- From Slack ----

  private async poll(live: Live): Promise<void> {
    const { conn } = live
    const now = this.deps.now()
    if (now < live.nextPollAt) return
    const botUserId = await this.botId()
    const messages = await this.deps.api.replies(conn.channelId, conn.threadTs, live.polledTs)
    if (live.isClosed) return
    const accepted = ownerReplies(messages, {
      ownerId: this.config.ownerId,
      botUserId,
      threadTs: conn.threadTs,
      afterTs: live.polledTs
    })
    live.desk.learn(messages)
    let hasHandled = false
    for (const reply of accepted) {
      const { ts, user, text } = reply
      // Read again after a restart, because an older reply still waited then.
      if (conn.handledTs.includes(ts)) continue
      const { isPrompt, note } = live.desk.judge(reply)
      const prompt = isPrompt ? toPrompt(text) : null
      if (note && (prompt || !isPrompt)) live.notes.push({ id: `answer:${ts}`, text: escapeSlack(note) })
      if (!isPrompt) {
        const later = conn.handledTs.filter((t) => isNewerTs(t, conn.lastSeenTs))
        conn.handledTs = [...later, ts].slice(-HANDLED_MAX)
        hasHandled = true
        continue
      }
      if (prompt === null) live.notes.push({ id: `undelivered:${ts}`, text: NO_TEXT })
      else live.inbox.push({ ts, user, prompt })
    }
    for (const { ts } of messages) if (isNewerTs(ts, live.polledTs)) live.polledTs = ts
    if (accepted.length) live.lastActivityAt = now
    if (hasHandled && live.inbox.length) this.persist()
    this.settleSeen(live)
    const awake = [...this.lives.values()].filter((other) => other.aliveSince).length
    const busyInterval = Math.max(TICK_MS, POLL_SPACING_MS * awake)
    const isQuiet = now - live.lastActivityAt > QUIET_AFTER_MS
    live.nextPollAt = now + (isQuiet ? Math.max(QUIET_POLL_MS, busyInterval) : busyInterval)
  }

  // With no reply left to deliver, everything read so far is handled.
  private settleSeen(live: Live): void {
    if (live.inbox.length || live.conn.lastSeenTs === live.polledTs) return
    live.conn.lastSeenTs = live.polledTs
    live.conn.handledTs = []
    this.save()
  }

  // Types the oldest waiting reply when the session can take it. Every other case leaves it
  // in the inbox, with the reason in `hold`.
  private async deliver(live: Live): Promise<void> {
    const terminal = this.deps.terminal(live.conn.paneStableId)
    if (!terminal || live.isClosed) return
    if (live.changed && !this.settleChanged(live, live.changed)) return
    if (live.pasted) return this.submit(live, terminal, live.pasted)
    // The owner setting may have changed since the reply was accepted.
    live.inbox = live.inbox.filter((reply) => reply.user === this.config.ownerId)
    const now = this.deps.now()
    if (!live.inbox.length) live.hold = null
    if (!live.inbox.length || now - live.aliveSince < SETTLE_MS) return
    if (now < live.turnDueUntil) return this.setHold(live, 'busy')

    const phase = sessionPhase(live.transcript)
    if (phase.kind === 'question' && !(await this.dismissQuestion(live, terminal, phase))) return
    const hold = await this.findHold(live, terminal)
    this.setHold(live, hold)
    if (hold) return

    // From findHold's last look to the paste nothing is awaited, so no key can come between.
    const [reply] = live.inbox
    const previousTs = live.conn.lastSeenTs
    live.conn.lastSeenTs = reply.ts
    try {
      // Saved first: a crash from here on loses the reply rather than running it twice.
      this.save()
    } catch (e) {
      live.conn.lastSeenTs = previousTs
      throw e
    }
    live.inbox.shift()
    // Bracketed for a single line too: should Claude exit at this very moment, a shell only
    // inserts pasted text and does not run it. The Enter that would run it comes in submit,
    // behind its own check.
    terminal.write(PASTE_START + reply.prompt + PASTE_END)
    const pasted = { ts: reply.ts, prompt: reply.prompt, at: this.deps.now(), revision: terminal.prompt().revision }
    live.pasted = pasted
    await this.deps.sleep(SUBMIT_DELAY_MS)
    await this.submit(live, terminal, pasted)
  }

  // Tells the thread that a reply changed on the Mac was not sent, unless the transcript shows
  // a prompt typed after the paste. An Enter proves nothing: it may have answered a dialog.
  // False while that is open; the next reply waits, or its own prompt would be taken for this.
  private settleChanged(live: Live, { ts, prompt, at, until }: Pasted & { until: number }): boolean {
    const { typedAt, queued } = live.transcript
    const isQueued = [...queued].some(([text, queuedAt]) => queuedAt >= at && text.includes(prompt.trim()))
    if (typedAt < at && !isQueued) {
      if (this.deps.now() < until) return false
      live.notes.push({ id: `changed:${ts}`, text: CHANGED_TEXT })
    }
    live.changed = null
    return true
  }

  private setHold(live: Live, reason: HoldReason | null): void {
    if (live.hold?.reason !== reason) live.hold = reason && { reason, since: this.deps.now() }
  }

  // Presses Enter on the pasted reply, or leaves it for a later round while a dialog is open.
  private async submit(live: Live, terminal: PaneTerminal, pasted: Pasted): Promise<void> {
    const hold = await this.findHold(live, terminal, pasted.revision)
    if (!this.hasClaude(live.conn.paneStableId)) {
      if (!this.isQuitting()) await this.end(live, 'session_ended')
      return
    }
    // Submitted, edited or cleared on the Mac meanwhile: it is the user's text now.
    if (terminal.prompt().revision !== pasted.revision) {
      live.changed = { ...pasted, until: this.deps.now() + TURN_START_MS }
      live.pasted = null
      this.settleSeen(live)
      return
    }
    this.setHold(live, hold)
    if (hold) return
    terminal.write('\r')
    live.pasted = null
    this.settleSeen(live)
    live.turnDueUntil = this.deps.now() + TURN_START_MS
    console.info('[slack] reply delivered')
  }

  // What keeps text or Enter from being typed now, or null. Everything slow is read first;
  // the answer itself is worked out without awaiting, so it holds for a write that follows at
  // once. `pasted` is the prompt's revision when the text in it is our own paste.
  private async findHold(live: Live, terminal: PaneTerminal, pasted: number | null = null): Promise<HoldReason | null> {
    const hasBusyAgent = await this.hasBusyAgent(live, terminal)
    await this.refresh(live)
    if (!this.canType(live)) return 'session'
    const { menusAt, entersAt, idleNeededAt, isUnknown, text, revision } = terminal.prompt()
    const isOfSession = (at: number): boolean => at >= live.sessionAt
    if (hasOpenMenu(live.transcript, menusAt.filter(isOfSession), entersAt.filter(isOfSession))) return 'menu'
    // Ctrl-C and Escape leave an empty prompt only when they were pressed while no turn ran.
    const isEmptied = idleNeededAt.every((at) => wasIdleAt(live.transcript, at))
    if (revision !== pasted && (isUnknown || !isEmptied || !DIALOG_KEYS.test(text))) return 'draft'
    const { kind } = sessionPhase(live.transcript)
    if (kind === 'tool') return 'permission'
    if (kind === 'busy') return 'busy'
    if (hasBusyAgent) return 'agent'
    return kind === 'question' ? 'question' : null
  }

  // A background agent's permission prompt can show while the main transcript looks idle, and
  // Enter would accept it. So an agent with an open tool call holds everything back, for as
  // long as its pane is open: nothing in the files tells a stopped agent from a waiting one.
  private async hasBusyAgent(live: Live, terminal: PaneTerminal): Promise<boolean> {
    if (!live.path) return true
    const dir = join(live.path.replace(/\.jsonl$/, ''), 'subagents')
    const names = await readdir(dir, { recursive: true }).catch(() => [])
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const path = join(dir, name)
      const info = await stat(path).catch(() => null)
      // An agent of an earlier run of Claude died with it, whatever its file says.
      if (!info || info.mtimeMs < terminal.startedAt) continue
      const { mtimeMs, size } = info
      let agent = live.agents.get(path)
      if (agent?.mtimeMs !== mtimeMs || agent.size !== size) {
        agent = { mtimeMs, size, hasOpenCall: (await readState(path, size, true)).pending.size > 0 }
        live.agents.set(path, agent)
      }
      if (agent.hasOpenCall) return true
    }
    return false
  }

  // Closes the open question with one Escape and waits until the transcript shows it is
  // gone. Never sent twice for one question, and never for a permission prompt.
  private async dismissQuestion(
    live: Live,
    terminal: PaneTerminal,
    { id }: Extract<SessionPhase, { kind: 'question' }>
  ): Promise<boolean> {
    // Not before the owner could see the question in the thread.
    if (live.conn.questionId !== id) return false
    const hold = await this.findHold(live, terminal)
    const phase = sessionPhase(live.transcript)
    const isOpen = hold === 'question' && phase.kind === 'question' && phase.id === id
    // Answered or dismissed on the Mac just now: the next round sees what the session does.
    if (!isOpen || live.dismissedId === id) {
      this.setHold(live, hold)
      return false
    }
    live.dismissedId = id
    terminal.dismiss()
    const until = this.deps.now() + DISMISS_TIMEOUT_MS
    while (this.deps.now() < until) {
      await this.deps.sleep(DISMISS_CHECK_MS)
      await this.refresh(live)
      if (sessionPhase(live.transcript).kind === 'idle') return true
    }
    this.setHold(live, 'question')
    return false
  }

  private canType(live: Live): boolean {
    return (
      !live.isClosed &&
      !this.isQuitting() &&
      this.hasClaude(live.conn.paneStableId) &&
      this.ownership(live) === 'ours'
    )
  }
}

function isPosted(lastKey: string | null, id: string, part: number): boolean {
  return !!lastKey?.startsWith(`${id}/`) && Number(lastKey.slice(id.length + 1)) >= part
}

async function readRange(path: string, start: number, end: number): Promise<Buffer> {
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(Math.max(0, end - start))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

// The conversation's state at byte `end`, from the lines shortly before it.
async function readState(path: string, end: number, isAgentFile = false): Promise<TranscriptState> {
  const state = newTranscriptState()
  const start = Math.max(0, end - PRIME_BYTES)
  for (const { line } of completeLines(await readRange(path, start, end), start)) {
    const entry = parseEntry(line, isAgentFile)
    if (entry) applyEntry(state, entry)
  }
  return state
}

// The offset just after the last complete line.
async function lastLineEnd(path: string): Promise<number> {
  const { size } = await stat(path)
  const start = Math.max(0, size - PRIME_BYTES)
  const at = (await readRange(path, start, size)).lastIndexOf(10)
  return at === -1 ? size : start + at + 1
}
