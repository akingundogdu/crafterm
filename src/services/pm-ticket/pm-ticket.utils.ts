import { shq } from '@core/services/exec/exec.service'
import type {
  PmTicketCreateRequest,
  PmTicketFailureReason,
  PmTicketLink,
  PmTicketResult
} from './pm-ticket.types'

// Pure parts of the PM ticket service: the headless command line, its stdin payload,
// and the validation of everything that comes back from Claude or from a link file.

type Json = Record<string, unknown>

const TICKET_KEY = /^[A-Z][A-Z0-9]*-[0-9]+$/
const PROJECT_KEY = /^[A-Z][A-Z0-9]*$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TITLE_MAX = 200
const MESSAGE_MAX = 200
const RELEASE_MAX = 60

const NULLABLE_STRING = { type: ['string', 'null'] }
const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    key: NULLABLE_STRING,
    taskId: NULLABLE_STRING,
    projectId: NULLABLE_STRING,
    release: NULLABLE_STRING,
    title: { type: 'string' },
    description: { type: 'string' },
    slug: { type: 'string' },
    error: NULLABLE_STRING
  },
  required: ['ok', 'key', 'taskId', 'projectId', 'release', 'title', 'slug', 'error']
}

const PM_TOOLS = [
  'pm_list_projects',
  'pm_list_columns',
  'pm_list_releases',
  'pm_list_assignees',
  'pm_list_tasks',
  'pm_get_task',
  'pm_create_release',
  'pm_create_task'
]
const ALLOWED_TOOLS = [
  ...PM_TOOLS.map((tool) => `mcp__pianopal-pm__${tool}`),
  'Bash(~/.claude/scripts/pm-active-release.sh:*)',
  'Read(~/.claude/skills/pm-ticket/**)'
].join(',')

// The script for `/bin/zsh -lic`. It takes no argument on purpose: every part is a
// constant, and the user's text only ever travels on stdin.
export function buildCreateScript(): string {
  const args = [
    '-p',
    '/crafterm-ticket-create --headless',
    '--model',
    'haiku',
    '--effort',
    'low',
    '--no-session-persistence',
    '--permission-mode',
    'dontAsk',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(RESULT_SCHEMA),
    '--tools',
    'Bash,Read',
    '--allowedTools',
    ALLOWED_TOOLS,
    '--disallowedTools',
    'Edit,Write,Agent'
  ]
  return `exec claude ${args.map(shq).join(' ')}`
}

// The JSON the run reads from stdin.
export function buildCreatePayload(req: PmTicketCreateRequest): string {
  const { request, title, projectKey, base, ref, retrySince } = req
  return JSON.stringify({ request, title, projectKey, base, ref, retrySince, dryRun: false })
}

export function isProjectKey(value: string): boolean {
  return PROJECT_KEY.test(value)
}

// The caller's attempt id is written to the log, so only a plain id gets there.
export function loggableRef(ref: unknown): string {
  return typeof ref === 'string' && /^[\w-]{1,64}$/.test(ref) ? ref : 'invalid'
}

// Same rule as the waiting hook: never a path outside the dir, never a hidden file.
export function isSafePaneId(paneId: unknown): paneId is string {
  return typeof paneId === 'string' && paneId !== '' && !paneId.includes('/') && !paneId.startsWith('.')
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// One printable line: the title is typed into a terminal and the message is shown in a
// dialog, so control characters must not get through.
function oneLine(value: string, max: number): string {
  return value
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, max)
    .trim()
}

const MESSAGES: Record<PmTicketFailureReason, string> = {
  invalid_request: "The project's issue key prefix must be capital letters and digits.",
  project_path: "The project's folder does not exist.",
  spawn_failed: 'The shell for the ticket run could not start.',
  timeout: 'Creating the ticket took too long and was stopped.',
  command_not_found: 'The claude command was not found.',
  exit_code: 'The ticket run ended with an error.',
  bad_output: 'The ticket run returned no readable result.',
  claude_error: 'Claude reported an error.',
  not_created: 'The ticket was not created.',
  invalid_ticket: 'The ticket run returned an invalid ticket.'
}

export function failure(reason: PmTicketFailureReason, detail?: unknown): PmTicketResult {
  const extra = typeof detail === 'string' ? oneLine(detail, MESSAGE_MAX) : ''
  return { ok: false, reason, message: extra ? `${MESSAGES[reason]} ${extra}` : MESSAGES[reason] }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// Claude's result object. With `verbose` on in the user's settings the same output is an
// array of messages, whose last result is the one that counts.
function envelopeOf(value: unknown): Json | null {
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i--) {
      const found = envelopeOf(value[i])
      if (found) return found
    }
    return null
  }
  if (!isObject(value)) return null
  return value.type === 'result' || 'structured_output' in value ? value : null
}

// The shell's startup files may print before the result, on their own lines or on the
// same one (a terminal title sequence has no newline). So: the last line that holds a
// result, read from any point where a JSON value can start in it.
function findEnvelope(stdout: string): Json | null {
  const lines = stdout.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    for (const start of line.matchAll(/\{"|\[\{/g)) {
      const found = envelopeOf(parseJson(line.slice(start.index)))
      if (found) return found
    }
  }
  return null
}

function linkFrom(value: Json): PmTicketLink | null {
  const { key, taskId, projectId } = value
  const release = value.release ?? null
  if (typeof key !== 'string' || !TICKET_KEY.test(key)) return null
  if (typeof taskId !== 'string' || !UUID.test(taskId)) return null
  if (typeof projectId !== 'string' || !UUID.test(projectId)) return null
  if (release !== null && typeof release !== 'string') return null
  return { key, taskId, projectId, release: release === null ? null : oneLine(release, RELEASE_MAX) || null }
}

export function parseCreateOutput(stdout: string, projectKey: string): PmTicketResult {
  const envelope = findEnvelope(stdout)
  if (!envelope) return failure('bad_output')
  if (envelope.is_error === true) return failure('claude_error', envelope.result)
  const result = envelope.structured_output
  if (!isObject(result) || typeof result.ok !== 'boolean') return failure('bad_output')
  if (!result.ok) return failure('not_created', result.error)

  const link = linkFrom(result)
  if (!link) return failure('invalid_ticket')
  if (!link.key.startsWith(`${projectKey}-`)) return failure('invalid_ticket', 'Its key belongs to another project.')
  const title = typeof result.title === 'string' ? oneLine(result.title, TITLE_MAX) : ''
  if (!title || typeof result.slug !== 'string') return failure('invalid_ticket')
  return { ok: true, ticket: { ...link, title, slug: result.slug } }
}

// A link file's content, or a link sent by the renderer. Null when anything is off:
// Claude's own commands write these files too, so nothing about them is assumed.
export function parseLink(value: unknown): PmTicketLink | null {
  const parsed = typeof value === 'string' ? parseJson(value) : value
  return isObject(parsed) ? linkFrom(parsed) : null
}
