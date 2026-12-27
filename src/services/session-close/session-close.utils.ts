import {
  applyEntry,
  isHarnessText,
  newTranscriptState,
  parseEntry,
  type TranscriptEntry
} from '@services/slack/slack-transcript.utils'

// Pure rules of closing a session: which request file counts, and what the transcript says
// about the turn that wrote it.

export const REQUEST_VALID_S = 10 * 60
const CLOCK_SLACK_S = 60
export const REQUEST_BYTES_MAX = 200
const VERSION = 1
// The end of a turn is written in several lines, and not every version of Claude Code writes
// the last of them. After this long without another line the text of the answer is enough.
const QUIET_MS = 15_000
// How long a prompt may take from Enter, and an event from the queue, to its line in the transcript.
const SENDING_MS = 5_000

// Whether a file holds a request of this moment: {"v":1,"at":<unix seconds>} and nothing else.
export function isRequest(text: string, now: number): boolean {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return false
  }
  if (typeof raw !== 'object' || raw === null || Object.keys(raw).sort().join() !== 'at,v') return false
  const { v, at }: { v?: unknown; at?: unknown } = raw
  if (v !== VERSION || typeof at !== 'number' || !Number.isSafeInteger(at)) return false
  const age = now / 1000 - at
  return age <= REQUEST_VALID_S && age >= -CLOCK_SLACK_S
}

export type TurnAfter = 'running' | 'over' | 'new_prompt' | 'interrupted'

// Something the user sent: a prompt, one put in the queue, or a "/" or "!" command.
function isFromUser(entry: TranscriptEntry): boolean {
  if (entry.kind === 'user') return entry.isTyped || entry.queuedText !== null || entry.isOutput
  if (entry.kind === 'queue') return !isHarnessText(entry.text)
  return entry.kind === 'note' && entry.isOutput
}

const QUEUE_STEP = /"type":"queue-operation","operation":"(enqueue|dequeue|remove|popAll)"/

const timeOf = (line: string): number => Date.parse(/"timestamp":"([^"]+)"/.exec(line)?.[1] ?? '') || 0

// How a line changes the number of queued prompts.
function queueStep(line: string): number {
  const operation = line.startsWith('{"type":"queue-operation"') ? QUEUE_STEP.exec(line)?.[1] : undefined
  if (!operation) return 0
  if (operation === 'popAll') return -Infinity
  return operation === 'enqueue' ? 1 : -1
}

// What became of the turn that asked at `since`, from the end of the transcript. The waiting
// mark (`waitingAt`) never ends a turn by itself: a permission prompt sets it too, and a Stop hook
// may still send Claude on. It only confirms the end of an answer without text. `enterAt` is when
// Enter last sent something from the prompt.
export function turnAfter(
  transcript: string,
  since: number,
  now: number,
  waitingAt: number | null,
  enterAt = 0
): TurnAfter {
  const state = newTranscriptState()
  let queued = 0
  let steppedAt = 0
  let writtenAt = 0
  for (const line of transcript.split('\n')) {
    const step = queueStep(line)
    if (step !== 0) steppedAt = timeOf(line)
    queued = Math.max(0, queued + step)
    const entry = line && parseEntry(line)
    if (!entry) continue
    writtenAt = Math.max(writtenAt, entry.at)
    if (entry.at > since) {
      if (entry.kind === 'user' && entry.isInterrupt) return 'interrupted'
      if (isFromUser(entry)) return 'new_prompt'
    }
    applyEntry(state, entry)
  }
  // The result of the call that wrote the request comes after it, and so does Claude's answer.
  if (state.pending.size || state.lastAt < since) return 'running'
  if (enterAt > writtenAt && now - enterAt < SENDING_MS) return 'running'
  // An event that wakes Claude leaves the queue right before the first line of its turn.
  if (steppedAt > state.lastAt && now - steppedAt < SENDING_MS) return 'running'
  const isMarked = (waitingAt ?? 0) >= state.lastAt
  const isQuiet = now - state.lastAt >= QUIET_MS
  // A prompt that was queued before the request is sent as soon as the turn ends.
  if (queued > 0 && !isQuiet) return 'running'
  const idleSince = state.idle.at(-1)
  const isIdle = idleSince?.to === Infinity && idleSince.from >= since
  if (state.isWaiting) return isIdle || isQuiet ? 'over' : 'running'
  return isMarked && isQuiet ? 'over' : 'running'
}
