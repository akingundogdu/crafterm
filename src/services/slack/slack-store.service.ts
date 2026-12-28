import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type {
  SlackConfig,
  SlackConnection,
  SlackJobOutcome,
  SlackJobReason,
  SlackJobRecord,
  SlackPermissionOutcome,
  SlackPermissionRequest,
  SlackSavedState
} from './slack.types'

type Json = Record<string, unknown>

const CHANNEL_ID = /^[CG][A-Z0-9]{6,20}$/
const MEMBER_ID = /^[UW][A-Z0-9]{6,20}$/
const BOT_TOKEN = /^xoxb-[A-Za-z0-9-]{10,250}$/

export const isChannelId = (value: string): boolean => CHANNEL_ID.test(value)
export const isMemberId = (value: string): boolean => MEMBER_ID.test(value)
export const isBotToken = (value: string): boolean => BOT_TOKEN.test(value)

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseConfig(value: unknown): SlackConfig {
  const { channelId, ownerId } = isObject(value) ? value : {}
  return {
    channelId: typeof channelId === 'string' && isChannelId(channelId) ? channelId : '',
    ownerId: typeof ownerId === 'string' && isMemberId(ownerId) ? ownerId : ''
  }
}

const OUTCOMES: SlackPermissionOutcome[] = ['allowed', 'denied', 'mac', 'closed']

function parseRequest(value: unknown): SlackPermissionRequest | null {
  if (!isObject(value)) return null
  const { id, number, ts } = value
  if (typeof id !== 'string' || typeof number !== 'number' || !Number.isSafeInteger(number)) return null
  const outcome = OUTCOMES.find((o) => o === value.outcome) ?? null
  return { id, number, ts: typeof ts === 'string' ? ts : null, outcome }
}

function parseConnection(value: unknown): SlackConnection | null {
  if (!isObject(value)) return null
  const { paneStableId, sessionId, channelId, threadTs, lastSeenTs, offset } = value
  if (typeof paneStableId !== 'string' || typeof sessionId !== 'string') return null
  if (typeof channelId !== 'string' || typeof threadTs !== 'string' || typeof lastSeenTs !== 'string') return null
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return null
  const nullable = (key: string): string | null => {
    const field = value[key]
    return typeof field === 'string' ? field : null
  }
  const strings = (key: string): string[] => {
    const field = value[key]
    return Array.isArray(field) ? field.filter((v) => typeof v === 'string') : []
  }
  const requests = Array.isArray(value.permissionRequests) ? value.permissionRequests : []
  const { permissionCount } = value
  const aliveAt = typeof value.aliveAt === 'number' ? value.aliveAt : Date.now()
  return {
    paneStableId,
    sessionId,
    channelId,
    threadTs,
    lastSeenTs,
    offset,
    lastPostedKey: nullable('lastPostedKey'),
    inflightKey: nullable('inflightKey'),
    questionId: nullable('questionId'),
    permissionId: nullable('permissionId'),
    queuedTs: nullable('queuedTs'),
    toldHolds: strings('toldHolds'),
    permissionRequests: requests.flatMap((r) => parseRequest(r) ?? []),
    permissionCount: typeof permissionCount === 'number' && Number.isSafeInteger(permissionCount) ? permissionCount : 0,
    handledTs: strings('handledTs'),
    aliveAt
  }
}

const JOB_STATES: SlackJobRecord['state'][] = ['accepting', 'starting', 'running', 'done']
const JOB_REASONS: Record<SlackJobReason, true> = {
  off: true,
  expired: true,
  malformed: true,
  not_owner: true,
  source_unreadable: true,
  already_used: true,
  ticket_open: true,
  unknown_repo: true,
  busy: true,
  worktree_failed: true,
  claude_not_started: true,
  connect_failed: true,
  interrupted: true
}
const isJobReason = (value: unknown): value is SlackJobReason => typeof value === 'string' && Object.hasOwn(JOB_REASONS, value)

function parseOwed(value: unknown): SlackJobOutcome | null {
  if (!isObject(value)) return null
  if (value.state === 'started') return { state: 'started', merges: value.merges === true }
  return value.state === 'failed' && isJobReason(value.reason) ? { state: 'failed', reason: value.reason } : null
}

function parseJobRecord(value: unknown): SlackJobRecord | null {
  if (!isObject(value)) return null
  const { id, ts, channelId, sourceKeys, paneStableId, ticket, at } = value
  if (typeof id !== 'string' || typeof ts !== 'string' || typeof channelId !== 'string') return null
  if (typeof paneStableId !== 'string' || typeof at !== 'number') return null
  // A record that is damaged further still says that its job was read, so it is not started.
  const state = JOB_STATES.find((s) => s === value.state) ?? 'done'
  const keys = (Array.isArray(sourceKeys) ? sourceKeys : []).filter((key): key is string => typeof key === 'string')
  return {
    id,
    ts,
    channelId,
    sourceKeys: keys,
    paneStableId,
    ticket: typeof ticket === 'string' ? ticket : null,
    merges: value.merges === true,
    state,
    at,
    owed: parseOwed(value.owed)
  }
}

// The bridge's own state file, owned by main. The renderer rewrites crafterm-state.json as a
// whole, so positions that must survive a crash cannot live there.
export function loadSlackState(path: string): SlackSavedState {
  let raw: unknown = null
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // no file yet, or an unreadable one: start empty
  }
  const saved = isObject(raw) ? raw : {}
  return {
    config: parseConfig(saved.config),
    isAnsweringPermissions: saved.isAnsweringPermissions === true,
    isStartingJobs: saved.isStartingJobs === true,
    connections: (Array.isArray(saved.connections) ? saved.connections : []).flatMap((c) => parseConnection(c) ?? []),
    jobs: (Array.isArray(saved.jobs) ? saved.jobs : []).flatMap((j) => parseJobRecord(j) ?? [])
  }
}

// Atomic: a temp file in the same dir, then a rename over the target.
export function saveSlackState(path: string, state: SlackSavedState): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, path)
}
