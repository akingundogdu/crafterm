import { BrowserWindow } from 'electron'
import { emit, Channel } from '@services/channels.main'
import { join } from 'path'
import { homedir } from 'os'
import { existsSync, statSync, openSync, readSync, closeSync, readdirSync } from 'fs'

// Claude encodes a project's cwd into the dir name by replacing "/" and "." with "-".
export function encodeClaudeCwd(cwd: string): string {
  return cwd.replace(/[/.]/g, '-')
}

// `~/.claude/projects` by default. `CRAFTERM_CLAUDE_DIR` overrides the root for
// test isolation (mirrors the CRAFTERM_STATE_DIR hook) so e2e never reads or
// writes the user's real Claude session data.
export const claudeProjectsDir = (): string =>
  process.env.CRAFTERM_CLAUDE_DIR || join(homedir(), '.claude', 'projects')

const SESSION_ID = /^[\w-]+$/

// The transcript of a session, or null. The encoded project-dir name is lossy and a session
// keeps the dir it started in, so every project dir is checked.
export function findTranscript(sessionId: string): string | null {
  if (!SESSION_ID.test(sessionId)) return null
  const root = claudeProjectsDir()
  try {
    for (const dir of readdirSync(root)) {
      const path = join(root, dir, `${sessionId}.jsonl`)
      if (existsSync(path)) return path
    }
  } catch {
    // no projects dir yet
  }
  return null
}

// Read just the head of a file (session prompts/cwd live near the top).
export function readHead(path: string, bytes = 16384): string {
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const buf = Buffer.alloc(bytes)
    const n = readSync(fd, buf, 0, bytes, 0)
    return buf.toString('utf8', 0, n)
  } catch {
    return ''
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

// The transcript files of the given sessions, found in one pass over the project dirs. A
// session can have a file in more than one of them. Throws when the projects dir can't be read.
export function findTranscripts(sessionIds: string[]): { sessionId: string; path: string }[] {
  const wanted = new Set(sessionIds.filter((id) => typeof id === 'string' && SESSION_ID.test(id)))
  const root = claudeProjectsDir()
  if (!wanted.size || !existsSync(root)) return []
  return readdirSync(root).flatMap((dir) => {
    let names: string[]
    try {
      names = readdirSync(join(root, dir))
    } catch {
      return [] // a plain file, or a dir that can't be read
    }
    return names
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => ({ sessionId: name.slice(0, -'.jsonl'.length), path: join(root, dir, name) }))
      .filter((file) => wanted.has(file.sessionId))
  })
}

// Most transcripts have a dated record at the very start; a long first record needs more.
const DATE_HEAD_BYTES = [16 * 1024, 256 * 1024]

// Epoch ms of the first record with a valid `timestamp` in the head of a transcript, or null.
export function firstRecordDate(path: string): number | null {
  for (const bytes of DATE_HEAD_BYTES) {
    for (const line of readHead(path, bytes).split('\n')) {
      if (!line.trim()) continue
      try {
        const record = JSON.parse(line) as { timestamp?: unknown } | null
        const at = typeof record?.timestamp === 'string' ? Date.parse(record.timestamp) : NaN
        if (at > 0) return at
      } catch {
        // a broken line, or the last one cut at the end of the head
      }
    }
  }
  return null
}

// Read the last `bytes` of a file — Claude appends custom-title / last-prompt
// records near the end of each session jsonl, so the tail is where they live.
export function readTail(path: string, bytes = 16384): string {
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const size = statSync(path).size
    const start = Math.max(0, size - bytes)
    const len = size - start
    const buf = Buffer.alloc(len)
    const n = readSync(fd, buf, 0, len, start)
    return buf.toString('utf8', 0, n)
  } catch {
    return ''
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

const LIST_ITEM = /^\s*(?:\d+[.)]|[-*+])\s/
// A `---` / `* * *` divider is not a list item, even though `* ` looks like one.
const THEMATIC_BREAK = /^\s*([-*_])(?:\s*\1){2,}\s*$/
const HEADING = /^\s*#{1,6}\s/
const TRAILING_MARKUP = /[*_`\s]+$/

const endsOnQuestionMark = (line: string): boolean => line.replace(TRAILING_MARKUP, '').endsWith('?')

// Does Claude's final text hand the turn back with a question? Either the text
// itself ends on a '?', or it ends on an options list whose lead-in line does
// ("How should we proceed?" followed by "1. … 2. …"). A heading lead-in
// ("## What changed?" + bullets) is a summary, not a question. Trailing markdown
// emphasis (`**…?**`) is ignored.
export function endsWithQuestion(text: string): boolean {
  const lines = text.split('\n')
  let hasList = false
  let isLastLine = true
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.trim()) continue
    if (THEMATIC_BREAK.test(line)) return false
    if (isLastLine && endsOnQuestionMark(line)) return true
    isLastLine = false
    // A list item, or an indented continuation / nested line of one.
    if (LIST_ITEM.test(line) || /^\s/.test(line)) {
      hasList ||= LIST_ITEM.test(line)
      continue
    }
    return hasList && !HEADING.test(line) && endsOnQuestionMark(line)
  }
  return false
}

// The pane files in the waiting dir (name -> mtimeMs). Hidden files (.DS_Store)
// are not panes; an entry removed mid-scan is skipped.
export function scanWaitingDir(dir: string): Map<string, number> {
  const out = new Map<string, number>()
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of names) {
    if (name.startsWith('.')) continue
    try {
      out.set(name, statSync(join(dir, name)).mtimeMs)
    } catch {
      // removed between readdir and stat
    }
  }
  return out
}

export function broadcastClaudeWaitingChanged(paneStableId: string, isWaiting: boolean): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      emit(win.webContents, Channel.Claude.WaitingChanged, { paneStableId, isWaiting })
    }
  }
}

export function broadcastClaudeSessionsChanged(cwd: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      emit(win.webContents, Channel.Claude.SessionsChanged, { cwd })
    }
  }
}
