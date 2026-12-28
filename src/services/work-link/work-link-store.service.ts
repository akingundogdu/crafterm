import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type { WorkLinkRecord, WorkLinkSavedState } from './work-link.types'

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const STATES: WorkLinkRecord['state'][] = ['starting', 'running', 'done']

function parseRecord(value: unknown): WorkLinkRecord | null {
  if (!isObject(value)) return null
  const { ref, key, paneStableId, at } = value
  if (typeof ref !== 'string' || typeof key !== 'string' || typeof paneStableId !== 'string') return null
  // A record that is damaged further still says that its link was used.
  const state = STATES.find((s) => s === value.state) ?? 'done'
  return { ref, key, paneStableId, state, at: typeof at === 'number' ? at : 0 }
}

// The state file of the links, owned by main like the one of the Slack bridge.
export function loadWorkLinks(path: string): WorkLinkSavedState {
  let raw: unknown = null
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // no file yet, or an unreadable one: start empty, and ask again
  }
  const saved = isObject(raw) ? raw : {}
  return {
    isAllowed: typeof saved.isAllowed === 'boolean' ? saved.isAllowed : null,
    links: (Array.isArray(saved.links) ? saved.links : []).flatMap((link) => parseRecord(link) ?? [])
  }
}

// Atomic: a temp file in the same dir, then a rename over the target.
export function saveWorkLinks(path: string, state: WorkLinkSavedState): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, path)
}
