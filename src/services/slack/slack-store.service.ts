import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type { SlackConfig, SlackConnection, SlackSavedState } from './slack.types'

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
  const toldHolds = Array.isArray(value.toldHolds) ? value.toldHolds.filter((v) => typeof v === 'string') : []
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
    toldHolds,
    aliveAt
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
    connections: (Array.isArray(saved.connections) ? saved.connections : []).flatMap((c) => parseConnection(c) ?? [])
  }
}

// Atomic: a temp file in the same dir, then a rename over the target.
export function saveSlackState(path: string, state: SlackSavedState): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, path)
}
