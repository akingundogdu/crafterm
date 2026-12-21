import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { dirname, join } from 'path'
import type { StatuslineResult, StatuslineSnapshot, StatuslineStatus } from './statusline.types'
import { parseStatusline } from './statusline.utils'

// Statusline integration: Crafterm becomes Claude Code's statusLine command through a
// pass-through bridge script, so the sidebar can read each pane's context usage while
// the user's previous statusline keeps working. Every path is a parameter so the
// logic can be tested against a temp dir; the IPC controller passes the real paths.

export interface StatuslinePaths {
  settingsPath: string // ~/.claude/settings.json
  binDir: string // <stateDir>/bin: bridge script + saved previous state
  bridgeSource: string // template the bridge script is copied from
}

const BRIDGE_NAME = 'statusline-bridge.sh'
const PREVIOUS_JSON = 'statusline-previous.json'
const PREVIOUS_COMMAND = 'statusline-previous-command'
const BACKUP_SUFFIX = '.crafterm-backup'
// Pane stable ids are UUIDs; anything else is refused so an id can never escape the dir.
const SAFE_ID = /^[A-Za-z0-9_-]+$/

type Json = Record<string, unknown>

type Loaded = { ok: true; settings: Json } | { ok: false; error: string }

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function ownCommand(binDir: string): string {
  return `sh "${join(binDir, BRIDGE_NAME)}"`
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

// Reads the settings file. A missing file is an empty object; malformed JSON is an
// error so install never overwrites a file it could not parse.
function loadSettings(settingsPath: string): Loaded {
  if (!existsSync(settingsPath)) return { ok: true, settings: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(settingsPath, 'utf8'))
  } catch (e) {
    return { ok: false, error: `Could not parse ${settingsPath}: ${errorMessage(e)}` }
  }
  if (!isObject(parsed)) return { ok: false, error: `${settingsPath} is not a JSON object` }
  return { ok: true, settings: parsed }
}

// Atomic write: a temp file in the same dir, then rename over the target.
function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.crafterm-tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n')
  renameSync(tmp, path)
}

function writeBridge(paths: StatuslinePaths): void {
  mkdirSync(paths.binDir, { recursive: true })
  const target = join(paths.binDir, BRIDGE_NAME)
  copyFileSync(paths.bridgeSource, target)
  // Explicit mode: Claude Code executes the statusline command directly.
  chmodSync(target, 0o755)
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function currentStatusLine(settings: Json): Json | null {
  return isObject(settings.statusLine) ? settings.statusLine : null
}

export function status(paths: StatuslinePaths): StatuslineStatus {
  const loaded = loadSettings(paths.settingsPath)
  const installed = loaded.ok && currentStatusLine(loaded.settings)?.command === ownCommand(paths.binDir)
  const previous = readText(join(paths.binDir, PREVIOUS_COMMAND))?.trim() ?? ''
  return { installed, previousCommand: previous === '' ? null : previous }
}

export function install(paths: StatuslinePaths): StatuslineResult {
  const loaded = loadSettings(paths.settingsPath)
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const settings = loaded.settings
  const command = ownCommand(paths.binDir)
  try {
    // Already ours: refresh the bridge script, keep the original backup untouched.
    if (currentStatusLine(settings)?.command === command) {
      writeBridge(paths)
      return { ok: true }
    }
    const previous = settings.statusLine === undefined ? null : settings.statusLine
    const previousObject = isObject(previous) ? previous : null
    const previousCommand =
      previousObject && previousObject.type === 'command' && typeof previousObject.command === 'string'
        ? previousObject.command
        : ''
    mkdirSync(paths.binDir, { recursive: true })
    writeFileSync(join(paths.binDir, PREVIOUS_JSON), JSON.stringify(previous, null, 2) + '\n')
    writeFileSync(join(paths.binDir, PREVIOUS_COMMAND), previousCommand)
    const backupPath = paths.settingsPath + BACKUP_SUFFIX
    if (existsSync(paths.settingsPath) && !existsSync(backupPath)) {
      mkdirSync(dirname(backupPath), { recursive: true })
      copyFileSync(paths.settingsPath, backupPath)
    }
    writeBridge(paths)
    settings.statusLine = { ...(previousObject ?? {}), type: 'command', command }
    writeJsonAtomic(paths.settingsPath, settings)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
}

export function uninstall(paths: StatuslinePaths): StatuslineResult {
  const loaded = loadSettings(paths.settingsPath)
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const settings = loaded.settings
  // Not ours (or not installed): nothing to restore.
  if (currentStatusLine(settings)?.command !== ownCommand(paths.binDir)) return { ok: true }
  const savedRaw = readText(join(paths.binDir, PREVIOUS_JSON))
  if (savedRaw === null) return { ok: false, error: 'Saved previous statusline is missing; nothing restored' }
  try {
    const saved: unknown = JSON.parse(savedRaw)
    if (saved === null) delete settings.statusLine
    else settings.statusLine = saved
    writeJsonAtomic(paths.settingsPath, settings)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: errorMessage(e) }
  }
}

// Reads each pane's statusline JSON. Missing, unreadable or invalid files are left
// out of the result; the file's mtime becomes updatedAt.
export function readSnapshots(ctxDir: string, stableIds: string[]): Record<string, StatuslineSnapshot> {
  const out: Record<string, StatuslineSnapshot> = {}
  for (const id of stableIds) {
    if (!SAFE_ID.test(id)) continue
    const file = join(ctxDir, `${id}.json`)
    try {
      const updatedAt = statSync(file).mtimeMs
      const snapshot = parseStatusline(JSON.parse(readFileSync(file, 'utf8')), updatedAt)
      if (snapshot) out[id] = snapshot
    } catch {
      /* missing or mid-write file: skip this pane for this tick */
    }
  }
  return out
}

// Deletes a pane's statusline file. Errors are ignored: the file may never have existed.
export function removeSnapshot(ctxDir: string, stableId: string): void {
  if (!SAFE_ID.test(stableId)) return
  try {
    unlinkSync(join(ctxDir, `${stableId}.json`))
  } catch {
    /* nothing to remove */
  }
}
