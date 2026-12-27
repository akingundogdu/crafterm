import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'fs'
import { join } from 'path'
import type { PaneTerminal } from '@core/services/terminal.manager/terminal.manager.types'
import { readTail } from '@services/claude/claude.utils'
import { isSafePaneId } from '@services/pm-ticket/pm-ticket.utils'
import { REQUEST_BYTES_MAX, REQUEST_VALID_S, isRequest, turnAfter } from './session-close.utils'
import type { SessionCloseDecision, SessionCloseTab } from './session-close.types'

const TICK_MS = 2_000
const GIVE_UP_MS = 5 * 60_000
const WINDOW_ANSWER_MS = 30_000
const TRANSCRIPT_BYTES = 1024 * 1024
// The script writes its file under a name like this first and then renames it.
const UNFINISHED = /^\.tmp\./
const UNFINISHED_MS = 60_000
// Keys of Claude's dialogs are no draft (see slack.service.ts).
const DIALOG_KEYS = /^[\dyn]{0,8}$/i

// Why a request waits, and why one ends without closing anything.
type HoldReason = 'turn_running' | 'no_transcript' | 'draft' | 'slack_pending'
type DropReason = 'new_prompt' | 'interrupted' | 'no_claude' | 'terminal_gone' | 'no_window' | 'replaced'
type Check = { hold: HoldReason } | { drop: DropReason } | null

export interface SessionCloseDeps {
  dir: () => string
  terminal: (paneStableId: string) => PaneTerminal | null
  isBusy: (paneStableId: string) => boolean // whether something runs in the pane's shell
  waitingSince: (paneStableId: string) => number | null
  transcriptPath: (paneStableId: string) => string | null
  isSlackSettled: (paneStableId: string) => boolean // the thread has everything it is owed
  endSlack: (paneStableId: string) => void
  askWindow: (paneStableId: string) => void
  isShuttingDown: () => boolean
  now: () => number
}

interface Request {
  at: number // when the file was written
  seenAt: number
  startedAt: number // of the terminal that asked
  askedAt: number // when the window was asked to close the tab; 0 before
}

// Closes a Claude session that asked for it. The script writes a file named after its own pane and
// takes no other. That is a convention and no protection: any process of the same user could write
// the file of another pane. All it could do is unload that terminal once its session is idle after
// a further turn, and the session is back when the terminal is opened. The window is asked once the turn is
// over and the Slack thread has everything, and main decides again when the window answers.
// No Electron here: session-close.main.ts wires the real terminals, Slack and IPC.
export class SessionCloseService {
  private readonly requests = new Map<string, Request>()
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly deps: SessionCloseDeps) {}

  // A request from before this start is about a terminal that is gone.
  start(): void {
    try {
      mkdirSync(this.deps.dir(), { recursive: true })
      for (const name of this.names()) this.remove(name)
    } catch {
      console.warn('[session-close] folder failed: not_ready')
    }
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.timer.unref()
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.requests.clear()
  }

  tick(): void {
    if (this.deps.isShuttingDown()) return
    this.collect()
    for (const [pane, request] of [...this.requests]) this.step(pane, request)
  }

  // The window is about to act on the tab. Everything is checked again, because the user may have
  // typed since it was asked. The Slack connection ends before the terminal does, so that the
  // thread hears the right reason.
  decide({ paneStableId, otherPaneIds, hasOpenWork }: SessionCloseTab): SessionCloseDecision {
    const request = this.requests.get(paneStableId)
    if (!request?.askedAt || this.deps.isShuttingDown()) return 'drop'
    const check = this.check(paneStableId, request)
    if (check) {
      if ('drop' in check) this.drop(paneStableId, check.drop)
      else request.askedAt = 0
      return 'drop'
    }
    this.requests.delete(paneStableId)
    if (hasOpenWork || otherPaneIds.some((id) => id !== paneStableId && this.deps.isBusy(id))) {
      this.log(paneStableId, 'marked as done, not unloaded: other_terminal_busy')
      return 'keep'
    }
    this.deps.endSlack(paneStableId)
    this.log(paneStableId, 'closed')
    return 'unload'
  }

  // ---- The files ----

  private collect(): void {
    for (const name of this.names()) {
      if (UNFINISHED.test(name) && this.isFresh(name)) continue
      this.take(name)
    }
  }

  // Everything in the folder gets removed, so a link to another folder is not followed.
  private names(): string[] {
    try {
      return lstatSync(this.deps.dir()).isDirectory() ? readdirSync(this.deps.dir()) : []
    } catch {
      return [] // no folder, no request
    }
  }

  private isFresh(name: string): boolean {
    try {
      return this.deps.now() - lstatSync(join(this.deps.dir(), name)).mtimeMs < UNFINISHED_MS
    } catch {
      return true // renamed just now
    }
  }

  // Every file is removed, whatever it holds. One that cannot be removed is not acted on: it
  // would close the terminal again after each start.
  private take(name: string): void {
    const at = this.read(name)
    if (!this.remove(name)) return
    if (at === null || !isSafePaneId(name)) return console.warn('[session-close] file ignored: malformed')
    const terminal = this.deps.terminal(name)
    if (!terminal || terminal.startedAt > at) return console.warn('[session-close] file ignored: pane_not_open')
    if (this.requests.has(name)) this.drop(name, 'replaced')
    const { startedAt } = terminal
    this.requests.set(name, { at, seenAt: this.deps.now(), startedAt, askedAt: 0 })
    this.log(name, 'requested')
  }

  // When a valid request was written, or null.
  private read(name: string): number | null {
    const path = join(this.deps.dir(), name)
    const now = this.deps.now()
    try {
      const info = lstatSync(path)
      if (!info.isFile() || info.size > REQUEST_BYTES_MAX || now - info.mtimeMs > REQUEST_VALID_S * 1000) return null
      return isRequest(readFileSync(path, 'utf8'), now) ? info.mtimeMs : null
    } catch {
      return null
    }
  }

  private remove(name: string): boolean {
    try {
      rmSync(join(this.deps.dir(), name), { recursive: true, force: true })
      return true
    } catch {
      console.warn('[session-close] file ignored: not_removed')
      return false
    }
  }

  // ---- One request ----

  private step(pane: string, request: Request): void {
    const now = this.deps.now()
    if (request.askedAt) {
      if (now - request.askedAt > WINDOW_ANSWER_MS) this.drop(pane, 'no_window')
      return
    }
    const check = this.check(pane, request)
    if (check && 'drop' in check) return this.drop(pane, check.drop)
    if (check) {
      if (now - request.seenAt <= GIVE_UP_MS) return
      this.requests.delete(pane)
      return this.log(pane, `given up: ${check.hold}`)
    }
    request.askedAt = now
    this.log(pane, 'window asked')
    this.deps.askWindow(pane)
  }

  // What keeps the session from being closed right now, or null.
  private check(pane: string, request: Request): Check {
    const terminal = this.deps.terminal(pane)
    if (!terminal || terminal.startedAt !== request.startedAt) return { drop: 'terminal_gone' }
    if (terminal.foreground() !== 'claude') return { drop: 'no_claude' }
    const path = this.deps.transcriptPath(pane)
    if (!path) return { hold: 'no_transcript' }
    const { text, isUnknown, entersAt } = terminal.prompt()
    const turn = turnAfter(
      readTail(path, TRANSCRIPT_BYTES),
      request.at,
      this.deps.now(),
      this.deps.waitingSince(pane),
      entersAt.at(-1)
    )
    if (turn === 'new_prompt' || turn === 'interrupted') return { drop: turn }
    if (turn === 'running') return { hold: 'turn_running' }
    if (isUnknown || !DIALOG_KEYS.test(text)) return { hold: 'draft' }
    return this.deps.isSlackSettled(pane) ? null : { hold: 'slack_pending' }
  }

  private drop(pane: string, reason: DropReason): void {
    this.requests.delete(pane)
    this.log(pane, `dropped: ${reason}`)
  }

  private log(pane: string, step: string): void {
    console.info(`[session-close] ${pane} ${step}`)
  }
}
