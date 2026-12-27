import { randomUUID } from 'crypto'
import {
  formatPermission,
  parsePermissionAnswer,
  permissionOutput,
  type PermissionPrompt
} from './slack-permission.utils'
import type {
  SlackConnection,
  SlackMessage,
  SlackPermissionOutcome as Outcome,
  SlackPermissionRequest,
  SlackReply
} from './slack.types'

// One waiting permission hook. Its connection stays open for as long as the dialog is open on
// the Mac and nobody has answered it.
export interface PermissionCall {
  paneStableId: string
  payload: string
  answer: (output: string) => boolean // false when the hook is already gone
  close: () => void // no decision: the dialog stays on the Mac
  onGone: (run: () => void) => void
}

// Our own answers are only known to be sent: the Mac may have answered at the same moment.
const OUTCOME_TEXT: Record<Outcome, string> = {
  allowed: 'sent to Claude: allowed once.',
  denied: 'sent to Claude: refused.',
  mac: 'answered or cancelled on the Mac.',
  closed: 'can no longer be answered from here. If it still waits, answer it on the Mac.'
}

interface Request {
  saved: SlackPermissionRequest
  call: PermissionCall | null // null for a request of an earlier run of the app
  text: string
  isComplete: boolean
  openedAt: number
  isPosted: boolean
  isToldOutcome: boolean
  outcomeTs: string | null // of the line that told the thread, once it was read back
}

export interface PermissionPost {
  id: string
  text: string
  onDone: () => void
}

// What becomes of a reply: `note` is told to the thread, and only a prompt goes to Claude.
export interface PermissionVerdict {
  isPrompt: boolean
  note: string | null
}

// A reply this soon after the request cannot have been written by somebody who read it.
const READING_S = 2
// A bare "yes" this soon after the thread was told the outcome is still meant for the request.
const LATE_S = 30
const KEPT_CLOSED = 20

const FOR_CLAUDE = 'If this was for Claude, send it again in a few more words, without "no," at the start.'
const PROMPT: PermissionVerdict = { isPrompt: true, note: null }
const told = (note: string): PermissionVerdict => ({ isPrompt: false, note })

// The permission requests of one connection. Only Slack's own timestamps are compared: which
// message was there first is a fact of the thread, not of this Mac's clock.
export class PermissionDesk {
  private requests: Request[]

  // Requests saved by an earlier run lost their hook with it. The thread is told their outcome.
  constructor(private readonly conn: SlackConnection) {
    this.requests = conn.permissionRequests.map((saved) => ({
      saved: Object.assign(saved, { outcome: saved.outcome ?? 'closed' }),
      call: null,
      text: '',
      isComplete: false,
      openedAt: 0,
      isPosted: true,
      isToldOutcome: false,
      outcomeTs: null
    }))
  }

  open(call: PermissionCall, prompt: PermissionPrompt, now: number): void {
    const number = ++this.conn.permissionCount
    const request: Request = {
      saved: { id: randomUUID(), number, ts: null, outcome: null },
      call,
      ...formatPermission(number, prompt),
      openedAt: now,
      isPosted: false,
      isToldOutcome: false,
      outcomeTs: null
    }
    this.requests.push(request)
    call.onGone(() => this.finish(request, 'mac'))
    console.info('[slack] permission request opened')
  }

  hasOpen(): boolean {
    return this.requests.some((r) => !r.saved.outcome)
  }

  // Whether nextPost has something, without counting a request as sent.
  owesPost(): boolean {
    return this.requests.some((r) => (r.saved.outcome ? !r.isToldOutcome : !r.isPosted))
  }

  // Whether the thread is told about a prompt that opened after `at` by a request.
  hasRequestSince(at: number): boolean {
    return this.requests.some((r) => r.openedAt >= at)
  }

  // Ends every open request without a decision.
  closeAll(): void {
    for (const request of [...this.requests]) {
      if (this.finish(request, 'closed')) request.call?.close()
    }
  }

  // The next message the thread is owed. A request counts as sent from the first try on: Slack
  // may have it although the answer was lost.
  nextPost(): PermissionPost | null {
    const opened = this.requests.find((r) => !r.saved.outcome && !r.isPosted)
    if (opened) {
      const { saved, text } = opened
      if (!this.isSent(opened)) this.conn.permissionRequests.push(saved)
      return { id: requestKey(saved), text, onDone: () => void (opened.isPosted = true) }
    }
    const ended = this.requests.find((r) => r.saved.outcome && !r.isToldOutcome)
    if (!ended?.saved.outcome) return null
    const text = `Request ${ended.saved.number}: ${OUTCOME_TEXT[ended.saved.outcome]}`
    return { id: outcomeKey(ended.saved), text, onDone: () => void (ended.isToldOutcome = true) }
  }

  // Finds the desk's own messages among the thread's, for their timestamps.
  learn(messages: SlackMessage[]): void {
    for (const { key, ts } of messages) {
      if (!key) continue
      for (const request of this.requests) {
        const { saved } = request
        if (key === `${requestKey(saved)}/0`) saved.ts ??= ts
        if (key !== `${outcomeKey(saved)}/0`) continue
        request.outcomeTs ??= ts
        this.conn.permissionRequests = this.conn.permissionRequests.filter((r) => r !== saved)
      }
    }
    const closed = this.requests.filter((r) => r.outcomeTs)
    const old = closed.slice(0, Math.max(0, closed.length - KEPT_CLOSED))
    this.requests = this.requests.filter((r) => !old.includes(r))
  }

  // Decides what one reply of the owner is, and carries the decision out. Only an answer with
  // the number of its request decides: a bare "yes" may be meant for something else that
  // Claude asked in the same thread.
  judge({ ts, text, hasFile }: SlackReply): PermissionVerdict {
    const answer = parsePermissionAnswer(text)
    const open = this.requests.filter((r) => !r.saved.outcome)
    if (!answer) {
      if (!open.length) return PROMPT
      const note = `This is no answer to a permission request, so it waits as a prompt for Claude. ${howToAnswer(open)}`
      return { isPrompt: true, note }
    }
    const near = this.requests.filter((r) => isNear(r, ts))
    const { number } = answer
    if (number === null) {
      const last = near.at(-1)
      if (!last) return PROMPT
      const why = open.length ? howToAnswer(open) : `Request ${last.saved.number} ${closedText(last)}`
      return this.ignore('number_missing', `Nothing was decided or sent to Claude. ${why} ${FOR_CLAUDE}`)
    }
    const request = this.requests.find((r) => r.saved.number === number)
    if (!request) {
      if (!near.length && number > this.conn.permissionCount) return PROMPT
      return this.ignore('unknown_number', `Nothing was decided: there is no open request ${number}.`)
    }
    if (request.saved.outcome) {
      return this.ignore('already_closed', `Nothing was decided: request ${number} ${closedText(request)}`)
    }
    if (hasFile) {
      return this.ignore('has_file', `Nothing was decided: answer request ${number} in a message without a file.`)
    }
    const { ts: askedTs } = request.saved
    if (!askedTs || Number(ts) - Number(askedTs) < READING_S) {
      return this.ignore('too_early', `Nothing was decided: the reply came too soon after request ${number}. Read it and answer again.`)
    }
    if (answer.isAllow && !request.isComplete) {
      return this.ignore('incomplete', `Request ${number} is not shown completely, so it cannot be allowed from here. Refuse it, or answer on the Mac.`)
    }
    // Set first: the hook goes away with the answer, which is not an answer on the Mac.
    request.saved.outcome = answer.isAllow ? 'allowed' : 'denied'
    const isAnswered = request.call?.answer(permissionOutput(answer)) ?? false
    if (!isAnswered) request.saved.outcome = 'mac'
    logEnd(request.saved.outcome)
    if (isAnswered) return { isPrompt: false, note: null }
    return this.ignore('already_closed', `Nothing was decided: request ${number} ${closedText(request)}`)
  }

  private ignore(reason: string, note: string): PermissionVerdict {
    console.info(`[slack] permission answer ignored: ${reason}`)
    return told(note)
  }

  // The first outcome counts. A request the thread never saw is forgotten.
  private finish(request: Request, outcome: Outcome): boolean {
    if (request.saved.outcome) return false
    request.saved.outcome = outcome
    if (!this.isSent(request)) this.requests = this.requests.filter((r) => r !== request)
    logEnd(outcome)
    return true
  }

  private isSent({ saved }: Request): boolean {
    return this.conn.permissionRequests.includes(saved)
  }
}

const CLOSED_BEFORE: Record<Outcome, string> = {
  allowed: 'was already allowed from here.',
  denied: 'was already refused from here.',
  mac: 'was already answered or cancelled on the Mac.',
  closed: 'can no longer be answered from here.'
}

const closedText = ({ saved: { outcome } }: Request): string => (outcome ? CLOSED_BEFORE[outcome] : '')

// What can be written for each open request. One that is not shown completely can only be refused.
function howToAnswer(open: Request[]): string {
  const words = open.map(({ isComplete, saved: { number } }) => (isComplete ? `"yes ${number}" or "no ${number}"` : `"no ${number}"`))
  return `An answer needs the number of its request: ${words.join('; ')}.`
}

const logEnd = (outcome: Outcome): void => console.info(`[slack] permission request ended: ${outcome}`)

const requestKey = ({ id }: SlackPermissionRequest): string => `request:${id}`
const outcomeKey = ({ id }: SlackPermissionRequest): string => `outcome:${id}`

// Whether a bare reply that is read now may mean this request. Until the thread was told the
// outcome it may, also when the request's own message is still on its way.
function isNear({ outcomeTs }: Request, ts: string): boolean {
  return !outcomeTs || Number(ts) - Number(outcomeTs) < LATE_S
}
