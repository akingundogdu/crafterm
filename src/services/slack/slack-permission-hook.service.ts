import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { dirname, join } from 'path'
import type { SlackSettingsError } from './slack.types'

// Puts Crafterm's permission hook into Claude Code's settings and takes it out again. Every
// other entry stays as it is. Paths are parameters so that tests work on a temp dir.

export interface PermissionHookPaths {
  settingsPath: string // ~/.claude/settings.json
  binDir: string // <stateDir>/bin
  scriptSource: string // template the script is copied from
}

type Json = Record<string, unknown>

const SCRIPT_NAME = 'slack-permission-hook.sh'
const BACKUP_SUFFIX = '.crafterm-slack-backup'
const EVENT = 'PermissionRequest'
const TRIES = 3
const TIMEOUT_S = 12 * 60 * 60 // Claude Code stops the hook then; the dialog stays

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const ownCommand = ({ binDir }: PermissionHookPaths): string => `sh "${join(binDir, SCRIPT_NAME)}"`

// Replaced in one step, because a hook may be starting from it.
export function writeHookScript({ binDir, scriptSource }: PermissionHookPaths): void {
  mkdirSync(binDir, { recursive: true })
  const target = join(binDir, SCRIPT_NAME)
  copyFileSync(scriptSource, `${target}.tmp`)
  chmodSync(`${target}.tmp`, 0o755)
  renameSync(`${target}.tmp`, target)
}

// The file's text, or null when there is none.
function readText(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

interface HookSettings {
  settings: Json
  hooks: Json
  groups: unknown[]
}

// The settings with the groups of our event, or null when the text is not what it should be.
function parseSettings(text: string | null): HookSettings | null {
  let settings: unknown
  try {
    settings = text === null ? {} : JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(settings)) return null
  const { hooks = {} } = settings
  if (!isObject(hooks)) return null
  const { [EVENT]: groups = [] } = hooks
  return Array.isArray(groups) ? { settings, hooks, groups } : null
}

const handlersOf = (group: unknown): unknown[] => (isObject(group) && Array.isArray(group.hooks) ? group.hooks : [])

// Puts `settings` in the place of a file that held `before`, with that file's own mode and
// indentation. False when somebody else changed the file meanwhile: nothing is written then.
function replaceSettings(path: string, before: string | null, settings: Json): boolean {
  const old = before ?? '{\n}\n'
  const isOneLine = !old.trim().includes('\n')
  const indent = isOneLine ? 0 : (/\n([ \t]+)"/.exec(old)?.[1] ?? 2)
  const tmp = `${path}.crafterm-tmp`
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(tmp, JSON.stringify(settings, null, indent) + (old.endsWith('\n') ? '\n' : ''), { mode: 0o600 })
    chmodSync(tmp, before === null ? 0o600 : statSync(path).mode & 0o777)
    if (readText(path) !== before) return false
    renameSync(tmp, path)
    return true
  } finally {
    rmSync(tmp, { force: true })
  }
}

// Reads the settings, lets `change` make the new ones (null: nothing to do), and writes them
// through a symlink to the real file. Starts over when the file changed in between.
function changeSettings(settingsPath: string, change: (found: HookSettings) => Json | null): SlackSettingsError | null {
  for (let i = 0; i < TRIES; i++) {
    const path = existsSync(settingsPath) ? realpathSync(settingsPath) : settingsPath
    const before = readText(path)
    const found = parseSettings(before)
    if (!found) return 'claude_settings_broken'
    const settings = change(found)
    if (!settings || replaceSettings(path, before, settings)) return null
  }
  return 'claude_settings_failed'
}

// A symlink to a file that is not there. Writing to it would replace the link.
function isDangling(path: string): boolean {
  return !existsSync(path) && (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false)
}

export function installHook(paths: PermissionHookPaths): SlackSettingsError | null {
  const { settingsPath } = paths
  const command = ownCommand(paths)
  const backup = settingsPath + BACKUP_SUFFIX
  try {
    if (isDangling(settingsPath)) return 'claude_settings_failed'
    return changeSettings(settingsPath, ({ settings, hooks, groups }) => {
      writeHookScript(paths)
      if (groups.flatMap(handlersOf).some((h) => isObject(h) && h.command === command)) return null
      // The first backup stays: it is the file from before Crafterm ever changed it.
      if (existsSync(settingsPath) && !existsSync(backup)) copyFileSync(settingsPath, backup)
      const own = { hooks: [{ type: 'command', command, timeout: TIMEOUT_S }] }
      return { ...settings, hooks: { ...hooks, [EVENT]: [...groups, own] } }
    })
  } catch {
    return 'claude_settings_failed'
  }
}

// Takes out our entry, and what held nothing else. The script stays: a running Claude session
// may still have the entry loaded. A broken file without our entry is not our concern.
export function uninstallHook(paths: PermissionHookPaths): SlackSettingsError | null {
  const command = ownCommand(paths)
  const isOwn = (handler: unknown): boolean => isObject(handler) && handler.command === command
  try {
    const scriptInJson = JSON.stringify(join(paths.binDir, SCRIPT_NAME)).slice(1, -1)
    if (!readText(paths.settingsPath)?.includes(scriptInJson)) return null
    return changeSettings(paths.settingsPath, ({ settings, hooks, groups }) => {
      if (!groups.flatMap(handlersOf).some(isOwn)) return null
      const left = groups.flatMap((group) => {
        const handlers = handlersOf(group)
        if (!isObject(group) || !handlers.some(isOwn)) return [group]
        const others = handlers.filter((handler) => !isOwn(handler))
        return others.length ? [{ ...group, hooks: others }] : []
      })
      if (left.length) hooks[EVENT] = left
      else delete hooks[EVENT]
      if (!Object.keys(hooks).length) delete settings.hooks
      return settings
    })
  } catch {
    return 'claude_settings_failed'
  }
}
