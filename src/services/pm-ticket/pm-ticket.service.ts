import { spawn, type ChildProcess } from 'child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  watch as fsWatch,
  writeFileSync,
  type FSWatcher
} from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { PmTicketCreateRequest, PmTicketFailureReason, PmTicketLink, PmTicketResult } from './pm-ticket.types'
import {
  buildCreatePayload,
  buildCreateScript,
  failure,
  isProjectKey,
  isSafePaneId,
  loggableRef,
  parseCreateOutput,
  parseLink
} from './pm-ticket.utils'

export interface PmTicketServiceOptions {
  spawn: typeof spawn
  watch: typeof fsWatch
  timeoutMs: number
  killGraceMs: number // SIGTERM to SIGKILL
  drainMs: number // how long stdout may stay open after the run has exited
  maxOutputBytes: number // more stdout than this stops the run
  reopenMs: number // first wait before a broken link watcher is opened again; doubles
  reopenMaxMs: number // the longest such wait
}

const DEFAULTS: PmTicketServiceOptions = {
  spawn,
  watch: fsWatch,
  timeoutMs: 120_000,
  killGraceMs: 3_000,
  drainMs: 1_000,
  maxOutputBytes: 4 * 1024 * 1024,
  reopenMs: 1_000,
  reopenMaxMs: 60_000
}

// The run is not part of any pane, so it must not carry a pane's identity: Claude's hooks
// would otherwise mark that pane as waiting when Crafterm itself was started from one.
function runEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CRAFTERM_')))
}

// PM tickets (pmTicket:*): creates one through a short headless Claude run, and keeps the
// link files that tie a pane to its ticket. No IPC wiring (see pm-ticket.main.ts).
export class PmTicketService {
  private readonly options: PmTicketServiceOptions
  private readonly running = new Set<ChildProcess>()
  private watcher: FSWatcher | null = null
  private watchTimer: NodeJS.Timeout | null = null
  private reopenTimer: NodeJS.Timeout | null = null
  private reopenCount = 0
  private seen = new Map<string, string>()

  constructor(options: Partial<PmTicketServiceOptions> = {}) {
    this.options = { ...DEFAULTS, ...options }
  }

  // Every way this can end is a typed result; it never rejects. The log gets the
  // attempt's ref with the key or the reason, never the request.
  async create(req: PmTicketCreateRequest): Promise<PmTicketResult> {
    const result = await this.run(req)
    const ref = loggableRef(req.ref)
    if (result.ok) console.info(`[pm-ticket] created ${result.ticket.key} (ref ${ref})`)
    else console.warn(`[pm-ticket] create failed: ${result.reason} (ref ${ref})`)
    return result
  }

  private run(req: PmTicketCreateRequest): Promise<PmTicketResult> {
    if (!isProjectKey(req.projectKey)) return Promise.resolve(failure('invalid_request'))
    const cwd = req.cwd.startsWith('~') ? join(homedir(), req.cwd.slice(1)) : req.cwd
    if (!cwd || !existsSync(cwd)) return Promise.resolve(failure('project_path'))

    return new Promise((resolve) => {
      // A login interactive shell: the PM key is exported in ~/.zshrc, which an app
      // launched from the Dock never reads. `detached` gives the run a process group of
      // its own, so a timeout also stops the MCP servers Claude started.
      const child = this.options.spawn('/bin/zsh', ['-lic', buildCreateScript()], {
        cwd,
        env: runEnv(),
        detached: true,
        stdio: ['pipe', 'pipe', 'ignore']
      })
      this.running.add(child)
      const chunks: Buffer[] = []
      let outputBytes = 0
      let stopReason: PmTicketFailureReason | null = null
      let exitCode: number | null = null
      let settleTimer: NodeJS.Timeout | undefined

      const finish = (result: PmTicketResult): void => {
        clearTimeout(timeout)
        clearTimeout(settleTimer)
        this.running.delete(child)
        // Whatever still holds the pipe must not keep feeding it.
        child.stdout?.destroy()
        resolve(result)
      }
      const finishRun = (): void => {
        const parsed = parseCreateOutput(Buffer.concat(chunks).toString('utf8'), req.projectKey)
        // Claude exits non-zero when it reports an error; its own message says more.
        if (exitCode === 0 || (!parsed.ok && parsed.reason === 'claude_error')) return finish(parsed)
        if (exitCode === 127) return finish(failure('command_not_found'))
        finish(failure('exit_code', exitCode === null ? 'It was stopped.' : `Exit code ${exitCode}.`))
      }
      const stop = (reason: PmTicketFailureReason): void => {
        clearTimeout(timeout)
        stopReason = reason
        chunks.length = 0
        killGroup(child, 'SIGTERM')
        // Settle only once the run is gone: a retry must not overlap a run that could
        // still create the ticket.
        settleTimer = setTimeout(() => {
          killGroup(child, 'SIGKILL')
          finish(failure(reason))
        }, this.options.killGraceMs)
      }
      const timeout = setTimeout(() => stop('timeout'), this.options.timeoutMs)

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stopReason) return
        outputBytes += chunk.length
        if (outputBytes <= this.options.maxOutputBytes) chunks.push(chunk)
        else if (exitCode === null) stop('bad_output')
        else finish(failure('bad_output')) // the run is gone; a background job is flooding
      })
      child.once('error', () => finish(failure('spawn_failed')))
      child.once('exit', (code) => {
        if (stopReason) {
          killGroup(child, 'SIGKILL') // whatever of the group outlived its leader
          return finish(failure(stopReason))
        }
        clearTimeout(timeout)
        exitCode = code
        // A background job from the user's .zshrc can hold stdout open, so 'close' may
        // never come.
        settleTimer = setTimeout(finishRun, this.options.drainMs)
        child.once('close', finishRun)
      })
      // The run may exit before it read its input (EPIPE); 'exit' reports that.
      child.stdin?.on('error', () => {})
      child.stdin?.end(buildCreatePayload(req))
    })
  }

  // Atomic: a temp file in the same dir, then a rename over the target. The temp name
  // starts with a dot, so the watcher skips it.
  writeLink(dir: string, paneStableId: string, value: PmTicketLink): boolean {
    const link = parseLink(value)
    if (!link || !isSafePaneId(paneStableId)) return false
    const tmp = join(dir, `.${paneStableId}.${process.pid}.tmp`)
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(tmp, JSON.stringify(link) + '\n')
      renameSync(tmp, join(dir, paneStableId))
      return true
    } catch {
      console.warn('[pm-ticket] link file could not be written')
      return false
    }
  }

  // The links of the given panes. A missing or malformed file is left out.
  readLinks(dir: string, paneStableIds: string[]): Record<string, PmTicketLink> {
    const out: Record<string, PmTicketLink> = {}
    for (const id of paneStableIds) {
      const link = isSafePaneId(id) ? readLink(dir, id) : null
      if (link) out[id] = link
    }
    return out
  }

  // Watch the link dir. Each change rescans it rather than trusting the event's file name
  // (macOS coalesces near-simultaneous writes and reports only one name), then reports
  // every new, rewritten or removed file. Files already there at start are not reported:
  // the renderer reads those with readLinks as it restores its panes.
  watchLinks(dir: string, onChange: (paneStableId: string, link: PmTicketLink | null) => void): boolean {
    if (this.watcher || this.reopenTimer) return true
    this.seen = scanLinks(dir)
    return this.openWatcher(dir, onChange)
  }

  private openWatcher(dir: string, onChange: (paneStableId: string, link: PmTicketLink | null) => void): boolean {
    const rescan = (): void => {
      const next = scanLinks(dir)
      for (const [id, stamp] of next) if (this.seen.get(id) !== stamp) onChange(id, readLink(dir, id))
      for (const id of this.seen.keys()) if (!next.has(id)) onChange(id, null)
      this.seen = next
    }
    // A broken watcher (or a dir that cannot be made yet) is tried again, waiting longer
    // each time up to a limit. The rescan then reports what changed in between.
    const reopenLater = (): void => {
      const delay = Math.min(this.options.reopenMs * 2 ** this.reopenCount, this.options.reopenMaxMs)
      this.reopenCount++
      this.reopenTimer = setTimeout(() => {
        this.reopenTimer = null
        if (this.openWatcher(dir, onChange)) rescan()
      }, delay)
    }
    try {
      mkdirSync(dir, { recursive: true })
      const watcher = this.options.watch(dir, { persistent: false }, () => {
        this.reopenCount = 0
        // Debounce: one write fires 2+ events on macOS.
        if (this.watchTimer) clearTimeout(this.watchTimer)
        this.watchTimer = setTimeout(() => {
          this.watchTimer = null
          rescan()
        }, 50)
      })
      watcher.on('error', () => {
        watcher.close()
        if (this.watcher !== watcher) return
        this.watcher = null
        reopenLater()
      })
      this.watcher = watcher
      return true
    } catch {
      reopenLater()
      return false
    }
  }

  dispose(): void {
    if (this.watchTimer) clearTimeout(this.watchTimer)
    this.watchTimer = null
    if (this.reopenTimer) clearTimeout(this.reopenTimer)
    this.reopenTimer = null
    this.watcher?.close()
    this.watcher = null
    for (const child of this.running) killGroup(child, 'SIGTERM')
  }
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    // the group is already gone
  }
}

// The panes whose link file names the ticket, open or not.
export function panesOfTicket(dir: string, key: string): string[] {
  return [...scanLinks(dir).keys()].filter((id) => readLink(dir, id)?.key === key)
}

function readLink(dir: string, paneStableId: string): PmTicketLink | null {
  try {
    return parseLink(readFileSync(join(dir, paneStableId), 'utf8'))
  } catch {
    return null
  }
}

// The pane files in the dir, each with a stamp that changes on every rewrite: a rename
// brings a new inode even when both writes land in the same millisecond.
function scanLinks(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of names) {
    if (!isSafePaneId(name)) continue
    try {
      const { mtimeMs, ino } = statSync(join(dir, name))
      out.set(name, `${mtimeMs}:${ino}`)
    } catch {
      // removed between readdir and stat
    }
  }
  return out
}
