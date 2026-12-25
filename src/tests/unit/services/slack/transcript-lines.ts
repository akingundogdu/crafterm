// Transcript lines in the shape Claude Code writes them: one line per content block.
let seq = 0
// The time the lines carry; a spec with a clock of its own replaces it.
export const lineClock = { now: (): number => Date.now() }
const stamp = (): string => new Date(lineClock.now()).toISOString()

type Block = Record<string, unknown>

function line(type: 'assistant' | 'user', content: unknown, message: Block, extra: Block): string {
  return JSON.stringify({
    type,
    uuid: `uuid-${++seq}`,
    isSidechain: false,
    timestamp: stamp(),
    message: { role: type, content, ...message },
    ...extra
  })
}

export function assistantText(text: string, opts: { id?: string; stop?: string; extra?: Block; model?: string } = {}): string {
  const message = { id: opts.id ?? `msg-${++seq}`, model: opts.model ?? 'claude', stop_reason: opts.stop ?? 'end_turn' }
  return line('assistant', [{ type: 'text', text }], message, opts.extra ?? {})
}

export function thinking(text: string, id: string, stop = 'end_turn'): string {
  return line('assistant', [{ type: 'thinking', thinking: text }], { id, model: 'claude', stop_reason: stop }, {})
}

export function toolUse(id: string, name = 'Bash', opts: { message?: string; input?: unknown; extra?: Block; model?: string } = {}): string {
  const message = { id: opts.message ?? `msg-${++seq}`, model: opts.model ?? 'claude', stop_reason: 'tool_use' }
  return line('assistant', [{ type: 'tool_use', id, name, input: opts.input ?? {} }], message, opts.extra ?? {})
}

export function toolResult(id: string, content = 'secret output', extra: Block = {}): string {
  return line('user', [{ type: 'tool_result', tool_use_id: id, content }], {}, extra)
}

export const userPrompt = (text: string, promptSource = 'typed'): string =>
  line('user', text, {}, { origin: { kind: 'human' }, promptSource })

export const interrupted = (): string =>
  line('user', [{ type: 'text', text: '[Request interrupted by user for tool use]' }], {}, {})

export const taskNotification = (): string =>
  line('user', '<task-notification>done</task-notification>', {}, { origin: { kind: 'task-notification' } })

export const metaPrompt = (text: string): string => line('user', text, {}, { isMeta: true })

// What a "/" command of Claude Code writes, as user lines or, in newer versions, system lines.
export const localCommand = (): string[] => [
  line('user', '<local-command-caveat>Caveat</local-command-caveat>', {}, { isMeta: true }),
  line('user', '<command-name>/x</command-name>', {}, {}),
  line('user', '<local-command-stdout>ok</local-command-stdout>', {}, {})
]
export const localCommandSystem = (): string[] =>
  ['<command-name>/x</command-name>', '<local-command-stdout>ok</local-command-stdout>'].map((content) =>
    JSON.stringify({ type: 'system', subtype: 'local_command', content, isMeta: false, timestamp: stamp() })
  )

export const shellCommand = (): string[] => [
  line('user', '<bash-input>ls</bash-input>', {}, {}),
  line('user', '<bash-stdout>x</bash-stdout><bash-stderr></bash-stderr>', {}, {})
]

export const compaction = (trigger: 'auto' | 'manual'): string[] => [
  JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger }, timestamp: stamp() }),
  line('user', 'Summary of the session', {}, { isCompactSummary: true, isVisibleInTranscriptOnly: true })
]

// Written when a prompt is typed while Claude works; it is sent later.
export const enqueued = (content: string): string =>
  JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: stamp(), content })

export const queuedPrompt = (kind: 'human' | 'task-notification'): string =>
  JSON.stringify({ type: 'attachment', timestamp: stamp(), attachment: { type: 'queued_command', prompt: 'x', origin: { kind } } })

export const apiError = (): string =>
  line(
    'assistant',
    [{ type: 'text', text: 'API Error: details' }],
    { id: `err-${++seq}`, model: '<synthetic>', stop_reason: 'stop_sequence' },
    { isApiErrorMessage: true }
  )

export const turnDuration = (): string =>
  JSON.stringify({ type: 'system', subtype: 'turn_duration', isSidechain: false, timestamp: stamp() })

export const QUESTION = {
  questions: [
    {
      header: 'Way',
      question: 'Which way?',
      multiSelect: false,
      options: [{ label: 'Left', description: 'the short one' }, { label: 'Right' }]
    }
  ]
}
