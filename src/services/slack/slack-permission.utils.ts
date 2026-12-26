import { z } from 'zod'
import { SLACK_TEXT_MAX, escapeSlack, stripControls, toSlackParts, unescapeSlack } from './slack-text.utils'

// Pure rules for answering Claude's permission prompts from Slack: what the hook may send,
// how a request is shown in the thread, and which reply counts as an answer.

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const hookSchema = z.object({
  session_id: z.string().min(1).max(200),
  cwd: z.string().max(1000),
  hook_event_name: z.literal('PermissionRequest'),
  tool_name: z.string().regex(/^[\w.-]{1,200}$/),
  // As JSON.parse gave it: z.record would leave out a "__proto__" key, and so hide a field.
  tool_input: z.custom<Record<string, unknown>>(isObject)
})

export interface PermissionPrompt {
  sessionId: string
  cwd: string
  toolName: string
  toolInput: Record<string, unknown>
}

// The hook's stdin JSON, or null for anything else. The sender is untrusted.
export function parsePermissionPrompt(payload: string): PermissionPrompt | null {
  let raw: unknown
  try {
    raw = JSON.parse(payload)
  } catch {
    return null
  }
  const parsed = hookSchema.safeParse(raw)
  if (!parsed.success) return null
  const { session_id: sessionId, cwd, tool_name: toolName, tool_input: toolInput } = parsed.data
  return { sessionId, cwd, toolName, toolInput }
}

// Everything that takes no visible room or changes how what is around it looks: control and
// bidi characters, zero-width ones, fillers, every space that is not the plain one, and marks
// drawn over or around the character before them.
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Z}\p{Default_Ignorable_Code_Point}\u{2800}\u{FFFC}\u{1D159}\u{334}-\u{338}\u{20D2}\u{20D3}\u{20D8}-\u{20DA}\u{20DD}-\u{20E0}\u{20E2}-\u{20E6}\u{20EA}\u{20EB}]/gu
// Slack may draw ":name:" as a picture, and a workspace can have a blank one.
const EMOJI_START = /:(?=[\p{L}\p{M}\p{N}_+'-]+:)/gu

// The text with nothing hidden in it. Long runs of blanks are named too: they could push the
// rest of a command out of sight.
export function showHidden(text: string): string {
  return text
    .replace(HIDDEN, (char) => {
      if (char === ' ' || char === '\n') return char
      if (char === '\t') return '⇥'
      return `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`
    })
    .replace(EMOJI_START, '[U+003A]')
    .replace(/ {41,}/g, (run) => `[${run.length} spaces]`)
    .replace(/(?:\n *){4,}\n/g, (run) => `\n[${run.split('\n').length - 2} empty lines]\n`)
}

// The input fields shown as text of their own, by tool. All others are shown as JSON.
const TEXT_FIELDS = new Map<string, [field: string, label: string][]>([
  ['Bash', [['command', 'Command']]],
  ['Edit', [['file_path', 'File'], ['old_string', 'Replace'], ['new_string', 'With']]],
  ['Write', [['file_path', 'File'], ['content', 'New content']]]
])

// Every line of the input starts with "| ", so none can pass for a line of the message itself.
function block(label: string, text: string): string {
  return `${label}:\n${showHidden(text).replace(/^/gm, '| ')}`
}

function describeInput({ toolName, toolInput }: PermissionPrompt): string {
  const rest = { ...toolInput }
  const blocks: string[] = []
  for (const [field, label] of TEXT_FIELDS.get(toolName) ?? []) {
    const value = rest[field]
    if (typeof value !== 'string') continue
    blocks.push(block(label, value))
    delete rest[field]
  }
  if (!blocks.length || Object.keys(rest).length) {
    blocks.push(block(blocks.length ? 'Other fields' : 'Input', JSON.stringify(rest, null, 2)))
  }
  return blocks.join('\n')
}

const DIRECTORY_MAX = 500
const howToAnswer = (n: number): string =>
  `Reply "yes ${n}" to allow it once, "no ${n}" to refuse it, or "no ${n}, <what to do instead>".`
const howToRefuse = (n: number): string =>
  `The request is too long to show here completely, so it cannot be allowed from Slack. Reply "no ${n}" or "no ${n}, <what to do instead>" to refuse it, or answer on the Mac.`

// The one message that asks for the decision. A request that does not fit is cut, says so,
// and is not complete: it must not be allowed from the thread.
export function formatPermission(number: number, prompt: PermissionPrompt): { text: string; isComplete: boolean } {
  const cwd = showHidden(prompt.cwd).replace(/\n/g, '[U+000A]')
  const head = `Permission request ${number}: ${prompt.toolName}\nDirectory: ${cwd.slice(0, DIRECTORY_MAX)}\n`
  const body = describeInput(prompt)
  const whole = escapeSlack(`${head}${body}\n\n${howToAnswer(number)}`)
  if (whole.length <= SLACK_TEXT_MAX && cwd.length <= DIRECTORY_MAX) return { text: whole, isComplete: true }
  const [start, end] = [escapeSlack(head), escapeSlack(`\n[cut]\n\n${howToRefuse(number)}`)]
  const [shown] = toSlackParts(body, SLACK_TEXT_MAX - start.length - end.length)
  return { text: start + shown + end, isComplete: false }
}

export interface PermissionAnswer {
  isAllow: boolean
  number: number | null // without one it decides nothing
  reason: string // what to do instead; only with a refusal
}

const ALLOW_WORDS = ['yes', 'y', 'ok', 'allow', 'evet', 'onay', 'onayla']
const DENY_WORDS = ['no', 'n', 'deny', 'hayir', 'reddet']
const ANSWER = /^(\p{L}+)(?:[^\S\n]+#?(\d{1,6}))?\s*(?:[.!]?|[,:\n]([^]*))$/u
const REASON_MAX = 4000

// The four letters I of Turkish count as one, whatever the case they were written in.
function foldWord(word: string): string {
  return word.normalize('NFC').replace(/[İIı]/g, 'i').toLowerCase()
}

// A Slack reply as a decision, or null when it is anything else. The whole reply has to be
// the answer: only a refusal may go on with a reason.
export function parsePermissionAnswer(slackText: string): PermissionAnswer | null {
  const text = stripControls(unescapeSlack(slackText)).normalize('NFC').trim()
  const match = ANSWER.exec(text)
  if (!match) return null
  const word = foldWord(match[1])
  const isAllow = ALLOW_WORDS.includes(word)
  if (!isAllow && !DENY_WORDS.includes(word)) return null
  if (isAllow && match[3] !== undefined) return null
  const reason = (match[3] ?? '').trim().slice(0, REASON_MAX)
  return { isAllow, number: match[2] ? Number(match[2]) : null, reason }
}

const DENY_MESSAGE = 'The user refused this from Slack.'

// The hook's answer to Claude Code: this one call, allowed or refused, and nothing more.
export function permissionOutput({ isAllow, reason }: PermissionAnswer): string {
  const decision = isAllow ? { behavior: 'allow' } : { behavior: 'deny', message: reason || DENY_MESSAGE }
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } })
}
