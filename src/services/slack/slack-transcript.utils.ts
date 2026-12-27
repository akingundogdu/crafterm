// Reads a Claude session transcript (~/.claude/projects/<dir>/<session>.jsonl) for the Slack
// bridge: which text may be posted, and whether the session can take a prompt.
//
// Claude writes one line per content block. The lines of one message share message.id and
// carry the message's stop_reason. Only the types below count: other line types (such as
// "api-request-blob") repeat message content and must never be read as conversation.

type Json = Record<string, unknown>

export interface ToolUse {
  id: string
  name: string
  input: unknown
}

export type TranscriptEntry =
  | {
      kind: 'assistant'
      id: string
      messageId: string
      at: number
      isEnded: boolean // the message ended the turn
      text: string
      isSynthetic: boolean // written by Claude Code itself: a notice, or a call made by a script tool
      isApiError: boolean
      toolUses: ToolUse[]
    }
  | { kind: 'user'; at: number; resultIds: string[]; isInterrupt: boolean; isTyped: boolean; queuedText: string | null; isOutput: boolean }
  // Neither of these starts or ends a turn.
  | { kind: 'note'; at: number; isOutput: boolean } // `isOutput`: a local command finished
  | { kind: 'queue'; at: number; text: string; isAdded: boolean } // a prompt queued, or sent from there
  | { kind: 'turn-end'; at: number }

interface PendingTool extends ToolUse {
  messageId: string
  at: number
  isSynthetic: boolean
}

export interface TranscriptState {
  pending: Map<string, PendingTool>
  isWaiting: boolean // the turn is over: Claude ended it, or the user interrupted it
  lead: { messageId: string; texts: string[] } | null // text of a message that goes on with a tool
  // When no turn ran. A period starts with the turn_duration line, which follows the stop
  // hooks, or with an interrupt; Claude's last text alone does not start one.
  idle: { from: number; to: number }[]
  // When the prompt was last seen in use, so that no menu covered it: the time a prompt was
  // typed. One that waited in the queue counts from when it was queued, not from its own line.
  typedAt: number
  typedTimes: number[]
  queued: Map<string, number>
  outputsAt: number[] // when "/" and "!" commands finished, in the order they were sent
  lastAt: number // last entry of the conversation itself
  hasApiError: boolean // an API error was reported and Claude has not answered since
}

export type SessionPhase =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'question'; id: string; input: unknown; lead: string }
  | { kind: 'tool'; id: string; at: number }

const INTERRUPT_MARK = '[Request interrupted by user'
const API_ERROR_TEXT = 'Claude stopped with an API error. The details are on the Mac.'

// What a "/" command of Claude Code itself leaves behind. The output comes last, once the
// command's menu is closed. Other lines marked isMeta do start a turn (a skill's text, a
// message of another session), and so does the output of a "!" command.
const LOCAL_COMMAND = /^\s*<(?:local-command-[a-z]+|command-name)>/
const LOCAL_OUTPUT = /^\s*<local-command-std(?:out|err)>/
const SHELL_OUTPUT = /^\s*<bash-std(?:out|err)>/
// promptSource of a prompt that was sent as it was typed. The third value is "queued".
const TYPED_SOURCES = ['typed', 'suggestion_accepted']
const KEPT = 50

function timeOf(raw: Json): number {
  return typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) || 0 : 0
}

// What Claude Code itself puts into the conversation or the queue, in the place of a prompt: the
// end of a background task, an event of a script, a message of another agent or session.
const HARNESS = /^\s*<(?:task-notification>|event\s|agent-message|cross-session-message)/

export const isHarnessText = (text: string): boolean => HARNESS.test(text)

// A person typed it, as opposed to a task notification or a message of another session.
function isHuman(origin: unknown): boolean {
  return isObject(origin) && origin.kind === 'human'
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function blocksOf(content: unknown): Json[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content.filter(isObject) : []
}

function textOf(blocks: Json[]): string {
  return blocks
    .flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : []))
    .join('\n')
    .trim()
}

// One transcript line as an entry of the main conversation, or null when it is none. The
// lines of a background agent's own file are all marked as sidechain; `isAgentFile` reads them.
export function parseEntry(line: string, isAgentFile = false): TranscriptEntry | null {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return null
  }
  if (!isObject(raw) || (raw.isSidechain === true && !isAgentFile)) return null
  const at = timeOf(raw)
  if (raw.type === 'system') {
    if (raw.subtype === 'turn_duration') return { kind: 'turn-end', at }
    if (raw.subtype !== 'local_command') return null
    return { kind: 'note', at, isOutput: typeof raw.content === 'string' && LOCAL_OUTPUT.test(raw.content) }
  }
  if (raw.type === 'queue-operation') {
    if (raw.operation !== 'enqueue' || typeof raw.content !== 'string') return null
    return { kind: 'queue', at, text: raw.content, isAdded: true }
  }
  // A prompt typed while Claude worked reaches the running turn as an attachment.
  if (raw.type === 'attachment' && isObject(raw.attachment) && raw.attachment.type === 'queued_command') {
    const { prompt, origin } = raw.attachment
    return typeof prompt === 'string' && isHuman(origin) ? { kind: 'queue', at, text: prompt, isAdded: false } : null
  }
  if (!isObject(raw.message)) return null
  const { message } = raw
  const blocks = blocksOf(message.content)

  if (raw.type === 'user') {
    const text = textOf(blocks)
    // A compaction comes at the prompt or in the middle of a turn, and leaves either as it is.
    if (raw.isCompactSummary === true) return { kind: 'note', at, isOutput: false }
    if (LOCAL_COMMAND.test(text)) return { kind: 'note', at, isOutput: LOCAL_OUTPUT.test(text) }
    const resultIds = blocks.flatMap((b) =>
      b.type === 'tool_result' && typeof b.tool_use_id === 'string' ? [b.tool_use_id] : []
    )
    const isInterrupt = text.startsWith(INTERRUPT_MARK)
    const isPrompt = raw.isMeta !== true && isHuman(raw.origin) && !isHarnessText(text)
    const isTyped = isPrompt && typeof raw.promptSource === 'string' && TYPED_SOURCES.includes(raw.promptSource)
    const queuedText = isPrompt && raw.promptSource === 'queued' ? text : null
    const isOutput = !isPrompt && SHELL_OUTPUT.test(text)
    return { kind: 'user', at, resultIds, isInterrupt, isTyped, queuedText, isOutput }
  }
  if (raw.type !== 'assistant' || typeof raw.uuid !== 'string') return null
  const stop = message.stop_reason
  return {
    kind: 'assistant',
    id: raw.uuid,
    messageId: typeof message.id === 'string' ? message.id : raw.uuid,
    at,
    isEnded: typeof stop === 'string' && stop !== 'tool_use' && stop !== 'pause_turn',
    text: textOf(blocks),
    isSynthetic: message.model === '<synthetic>',
    isApiError: raw.isApiErrorMessage === true,
    toolUses: blocks.flatMap((b) =>
      b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string'
        ? [{ id: b.id, name: b.name, input: b.input }]
        : []
    )
  }
}

export function newTranscriptState(): TranscriptState {
  return {
    pending: new Map(),
    isWaiting: false,
    lead: null,
    idle: [],
    typedAt: 0,
    typedTimes: [],
    queued: new Map(),
    outputsAt: [],
    lastAt: 0,
    hasApiError: false
  }
}

function startIdle(state: TranscriptState, at: number): void {
  const last = state.idle.at(-1)
  if (last?.to === Infinity) last.from = Math.max(last.from, at)
  else state.idle = [...state.idle, { from: at, to: Infinity }].slice(-KEPT)
}

function endIdle(state: TranscriptState, at: number): void {
  const last = state.idle.at(-1)
  if (last?.to === Infinity) last.to = at
}

function addTyped(state: TranscriptState, at: number): void {
  state.typedAt = Math.max(state.typedAt, at)
  state.typedTimes = [...state.typedTimes, at].slice(-KEPT)
}

function takeQueued(state: TranscriptState, text: string): void {
  const at = state.queued.get(text)
  if (at !== undefined) addTyped(state, at)
  state.queued.delete(text)
}

function addOutput(state: TranscriptState, at: number): void {
  state.outputsAt = [...state.outputsAt, at].slice(-KEPT)
}

// Applies one entry and returns the text to post for it: only text of a message that ended
// Claude's turn. Text before a tool call is a progress note; it is kept as the lead of a
// question asked in the same message. An API error becomes one short notice.
export function applyEntry(state: TranscriptState, entry: TranscriptEntry): string | null {
  if (entry.kind === 'turn-end') {
    if (state.pending.size) return null
    state.isWaiting = true
    startIdle(state, entry.at)
    return null
  }
  if (entry.kind === 'note') {
    if (entry.isOutput) addOutput(state, entry.at)
    return null
  }
  if (entry.kind === 'queue') {
    if (!entry.isAdded) takeQueued(state, entry.text)
    else {
      if (state.queued.size >= KEPT) state.queued.clear()
      state.queued.set(entry.text, entry.at)
    }
    return null
  }
  state.lastAt = Math.max(state.lastAt, entry.at)
  if (entry.kind === 'user') {
    if (entry.isTyped) addTyped(state, entry.at)
    if (entry.isOutput) addOutput(state, entry.at)
    if (entry.queuedText !== null) takeQueued(state, entry.queuedText)
    for (const id of entry.resultIds) state.pending.delete(id)
    if (entry.isInterrupt) state.pending.clear()
    state.isWaiting = entry.isInterrupt
    if (entry.isInterrupt) startIdle(state, entry.at)
    else endIdle(state, entry.at)
    return null
  }
  const { messageId, at, isSynthetic } = entry
  // A new message of the model can only follow once every earlier tool call has its result. A
  // script tool's own calls are logged as synthetic messages while the script still runs.
  if (!isSynthetic) {
    for (const [id, tool] of state.pending) if (tool.messageId !== messageId) state.pending.delete(id)
    if (state.lead?.messageId !== messageId) state.lead = null
    state.hasApiError = false
  }
  for (const tool of entry.toolUses) state.pending.set(tool.id, { ...tool, messageId, at, isSynthetic })
  // A thinking block carries the final stop_reason before the text of its message is written.
  state.isWaiting = entry.isEnded && entry.text !== '' && !state.pending.size
  endIdle(state, at)
  if (entry.isApiError) {
    if (state.hasApiError) return null
    state.hasApiError = true
    return API_ERROR_TEXT
  }
  if (!entry.text || isSynthetic) return null
  if (entry.isEnded) return entry.text
  state.lead ??= { messageId, texts: [] }
  state.lead.texts.push(entry.text)
  return null
}

// Whether a menu, or a dialog answered with Enter, may still cover the prompt or text in it.
// A prompt typed later shows that none does. A command that finished closed what its own Enter
// had opened: commands finish in the order they were sent, so each output belongs to the
// oldest Enter that did not send a prompt.
export function hasOpenMenu(state: TranscriptState, menusAt: number[], entersAt: number[]): boolean {
  const open = [...entersAt]
  for (const typedAt of [...state.typedTimes].sort((a, b) => a - b)) {
    const sent = open.filter((at) => at <= typedAt).length - 1
    if (sent >= 0) open.splice(sent, 1)
  }
  for (const at of state.outputsAt) if (open.length && open[0] <= at) open.shift()
  return [...menusAt, ...open].some((at) => at > state.typedAt)
}

// Whether a key pressed at `at` came while no turn and no stop hook ran.
export function wasIdleAt(state: TranscriptState, at: number): boolean {
  return state.idle.some(({ from, to }) => at > from && at < to)
}

// What the session waits for. A question asked beside other tool calls counts as a tool
// until those calls are done, unless the other call is the script that asks it.
export function sessionPhase(state: TranscriptState): SessionPhase {
  const pending = [...state.pending.values()]
  if (!pending.length) return { kind: state.isWaiting ? 'idle' : 'busy' }
  const first = pending.find((tool) => tool.name === 'AskUserQuestion') ?? pending[0]
  const other = pending.find((t) => t.name !== 'AskUserQuestion' && !(first.isSynthetic && !t.isSynthetic))
  if (other) return { kind: 'tool', id: other.id, at: other.at }
  const lead = state.lead?.messageId === first.messageId ? state.lead.texts.join('\n\n') : ''
  return { kind: 'question', id: first.id, input: first.input, lead }
}

// The complete lines of a transcript chunk that starts at byte `base`, each with the byte
// offset just after it. A last line without its newline is still being written: it is left out.
export function completeLines(chunk: Buffer, base: number): { line: string; end: number }[] {
  const out: { line: string; end: number }[] = []
  let start = 0
  for (let nl = chunk.indexOf(10); nl !== -1; nl = chunk.indexOf(10, start)) {
    out.push({ line: chunk.toString('utf8', start, nl), end: base + nl + 1 })
    start = nl + 1
  }
  return out
}

// The question's text with numbered options, from an AskUserQuestion input.
export function formatQuestion(input: unknown): string {
  const questions = isObject(input) && Array.isArray(input.questions) ? input.questions.filter(isObject) : []
  const text = (value: unknown): string => (typeof value === 'string' ? value : '')
  const blocks = questions.map((q) => {
    const options = Array.isArray(q.options) ? q.options.filter(isObject) : []
    const lines = options.map((o, i) => {
      const description = text(o.description)
      return `${i + 1}. ${text(o.label)}${description ? ` - ${description}` : ''}`
    })
    return [text(q.question) + (q.multiSelect === true ? ' (more than one answer is possible)' : ''), ...lines].join('\n')
  })
  return ['Claude asks:', ...blocks, 'Reply in this thread to answer.'].join('\n\n')
}

// How the session of a transcript was started, from the file's first lines: "cli" for one in
// a terminal, "sdk-cli" for `claude -p`, which another session may run in a tool call.
export function entrypointOf(head: string): string | null {
  return /"entrypoint":"([a-z0-9_-]+)"/i.exec(head)?.[1] ?? null
}
