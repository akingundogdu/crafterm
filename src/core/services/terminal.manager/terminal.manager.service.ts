import type { BrowserWindow, WebContents } from 'electron'
import { basename, join } from 'path'
import { homedir } from 'os'
import { existsSync } from 'fs'
import * as pty from 'node-pty'
import { Channel } from '@services/channels'
import { env as appEnv, ENV_NAMES } from '@configs/environment-variables'
import { resolveShell } from '../shell-resolver/shell-resolver.service'
import {
  claudeCtxDir,
  claudeSessionMapDir,
  claudeWaitingDir,
  permissionSocketPath,
  pmTicketDir,
  sessionCloseDir
} from '../paths/paths.service'
import { newPromptState, nextPrompt, type PromptState } from './terminal.manager.utils'
import type { PaneTerminal, TerminalManagerDeps } from './terminal.manager.types'

// One real PTY (zsh) per terminal pane, keyed by an id we hand back to the renderer.
const ptys = new Map<string, pty.IPty>()
// Which window currently receives a pane's output (main window, or a pop-out).
const owners = new Map<string, WebContents>()
// Open pop-out windows, keyed by the pane id they host.
const popouts = new Map<string, BrowserWindow>()
// What terminalOfPane needs to know about each interactive pane, keyed by pty id.
const paneRecords = new Map<string, { stableId: string; shell: string; startedAt: number; prompt: PromptState }>()
let seq = 0
// True from the moment every pty is being killed (quit or update) until a new one starts.
let isDrainStarted = false

let deps: TerminalManagerDeps = {
  getMainWindow: () => null,
  isShellIntegrationReady: () => false,
  getZdotDir: () => ''
}

export function init(d: TerminalManagerDeps): void {
  deps = d
}

// Guard every renderer message: during shutdown a PTY can still emit data/exit
// after the window's webContents is destroyed. A plain `mainWindow?.` check is
// not enough — the object is destroyed but not null — so `.send()` would throw
// "Object has been destroyed" (one uncaught exception, i.e. one dialog, per PTY).
export function sendToRenderer(channel: string, payload: unknown): void {
  const mainWindow = deps.getMainWindow()
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

// Route a pane's stream to the window that currently owns it (a pop-out window,
// or the main window by default). Same destroyed-guards as sendToRenderer.
export function sendToOwner(id: string, channel: string, payload: unknown): void {
  const wc = owners.get(id)
  if (wc && !wc.isDestroyed()) {
    wc.send(channel, payload)
    return
  }
  sendToRenderer(channel, payload)
}

// A pane's output goes to the window that owns it. A popped-out pane's output
// also reaches the main window, whose xterm stays alive behind the placeholder,
// so docking the pane back shows everything that ran while it was out.
export function sendOutput(id: string, data: string): void {
  sendToOwner(id, Channel.Pty.Data, { id, data })
  const wc = owners.get(id)
  const mainWindow = deps.getMainWindow()
  if (!wc || wc.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return
  if (wc.id !== mainWindow.webContents.id) sendToRenderer(Channel.Pty.Data, { id, data })
}

// --- PTY bridge: this is where "web" reaches the real shell, via the Node main process ---

export function create(
  sender: WebContents,
  opts: { cwd?: string; env?: Record<string, string>; shell?: string }
): string {
  const id = String(++seq)
  owners.set(id, sender) // the window that created it receives its output
  const shell = resolveShell(opts?.shell)
  let cwd = opts?.cwd || homedir()
  if (cwd.startsWith('~')) cwd = join(homedir(), cwd.slice(1))
  if (!existsSync(cwd)) cwd = homedir() // fall back if the saved path is gone
  // Renderer-supplied env wins over the inherited environment so that
  // CRAFTERM_PANE_ID always reflects the pane that owns this PTY.
  const env = { ...process.env, ...(opts?.env ?? {}) }
  if (opts?.env?.[ENV_NAMES.PaneId]) env[ENV_NAMES.PaneId] = opts.env[ENV_NAMES.PaneId]
  // Point the SessionStart hook at the pane->session map dir so it records this
  // pane's CURRENT Claude session id (following /clear + compact rolls). Paths
  // stay in main; the hook reads this env var and writes <dir>/<CRAFTERM_PANE_ID>.
  env[ENV_NAMES.SessionMapDir] = claudeSessionMapDir()
  // Point the waiting hook at the dir main watches for "Claude waits on the user".
  env[ENV_NAMES.WaitingDir] = claudeWaitingDir()
  // Point Claude's ticket commands at the dir that links each pane to its PM ticket.
  env[ENV_NAMES.PmTicketDir] = pmTicketDir()
  // Point a session that wants to be closed at the dir main reads.
  env[ENV_NAMES.SessionCloseDir] = sessionCloseDir()
  // Point the statusline bridge at the dir that holds each pane's Claude statusline JSON.
  env[ENV_NAMES.CtxDir] = claudeCtxDir()
  // Point the permission hook at main's socket, also while answering from Slack is off: it can
  // be turned on while this shell runs.
  env[ENV_NAMES.PermissionSocket] = permissionSocketPath()
  // Route zsh through our ZDOTDIR shim so a preexec hook records the last
  // command for this pane (restored as pre-typed text). USER_ZDOTDIR points the
  // shim at the user's real rc dir so their config still loads.
  if (deps.isShellIntegrationReady() && /zsh/.test(shell)) {
    env[ENV_NAMES.UserZdotdir] = appEnv.zdotDir() || homedir()
    env[ENV_NAMES.Zdotdir] = deps.getZdotDir()
  }
  const startedAt = Date.now()
  const p = pty.spawn(shell, ['-l'], {
    name: 'xterm-256color',
    cols: 80,
    rows: 24,
    cwd,
    env: env as { [key: string]: string }
  })

  // Both callbacks are invoked by node-pty through a native ThreadSafeFunction.
  // A throw escaping here (e.g. webContents.send() on a disposed frame during
  // shutdown) is turned into an uncatchable C++ exception by node-pty and
  // aborts the whole process — it does NOT route through `uncaughtException`.
  // So every callback body must be wrapped to never throw back into native code.
  p.onData((data) => {
    try {
      sendOutput(id, data)
    } catch {
      /* renderer gone / frame disposed — never let it reach node-pty */
    }
  })
  p.onExit(() => {
    try {
      sendToOwner(id, Channel.Pty.Exit, { id })
    } catch {
      /* ignore: same teardown race as above */
    }
    ptys.delete(id)
    owners.delete(id)
    paneRecords.delete(id)
  })

  ptys.set(id, p)
  isDrainStarted = false
  const stableId = opts?.env?.[ENV_NAMES.PaneId]
  if (stableId) paneRecords.set(id, { stableId, shell: basename(shell), startedAt, prompt: newPromptState() })
  return id
}

// A pop-out window adopts an existing pane: its output now flows to that window.
export function adopt(id: string, sender: WebContents): void {
  if (ptys.has(id)) owners.set(id, sender)
}

export function write(id: string, data: string): void {
  const record = paneRecords.get(id)
  if (record) record.prompt = nextPrompt(record.prompt, data, Date.now())
  ptys.get(id)?.write(data)
}

// The live terminal of the pane with this stable id (CRAFTERM_PANE_ID), or null.
export function terminalOfPane(stableId: string): PaneTerminal | null {
  for (const [id, record] of paneRecords) {
    if (record.stableId !== stableId || !ptys.has(id)) continue
    return {
      startedAt: record.startedAt,
      foreground: () => {
        try {
          return ptys.get(id)?.process ?? null
        } catch {
          return null // the pty closed under us
        }
      },
      write: (data) => write(id, data),
      dismiss: () => ptys.get(id)?.write('\x1b'),
      prompt: () => record.prompt
    }
  }
  return null
}

// Whether something other than the pane's own shell has its foreground. A job in the background
// of that shell is not seen.
export function isPaneBusy(stableId: string): boolean {
  const foreground = terminalOfPane(stableId)?.foreground()
  if (!foreground) return false
  const shell = [...paneRecords.values()].find((record) => record.stableId === stableId)?.shell
  return basename(foreground).replace(/^-/, '') !== shell
}

export function isDraining(): boolean {
  return isDrainStarted
}

export function resize(id: string, cols: number, rows: number): void {
  try {
    ptys.get(id)?.resize(cols, rows)
  } catch {
    /* resize can throw if the pty just died — safe to ignore */
  }
  // A popped-out pane's main-window xterm follows its window's grid, so the
  // output mirrored to it (see sendOutput) draws on a grid of the same size.
  if (popouts.has(id)) sendToRenderer(Channel.Popout.Resized, { id, cols, rows })
}

export function kill(id: string): void {
  ptys.get(id)?.kill()
  ptys.delete(id)
  owners.delete(id)
  paneRecords.delete(id)
}

// --- Accessors for callers still living in index.ts (background processes,
// pop-out windows, pane:info/git handlers) until their own phases migrate. ---
export function get(id: string): pty.IPty | undefined {
  return ptys.get(id)
}

export function has(id: string): boolean {
  return ptys.has(id)
}

export function set(id: string, p: pty.IPty): void {
  ptys.set(id, p)
}

export function remove(id: string): void {
  ptys.delete(id)
}

export function setOwner(id: string, wc: WebContents): void {
  owners.set(id, wc)
}

export function deleteOwner(id: string): void {
  owners.delete(id)
}

export function count(): number {
  return ptys.size
}

export function getPopout(id: string): BrowserWindow | undefined {
  return popouts.get(id)
}

export function setPopout(id: string, win: BrowserWindow): void {
  popouts.set(id, win)
}

export function deletePopout(id: string): void {
  popouts.delete(id)
}

// Kill every live PTY and wait for each one to ACTUALLY exit. This is the fix
// for the update-restart crash: if PTYs are killed inside `before-quit` and the
// handler returns immediately (while the Node environment then tears down),
// node-pty's exit callbacks race the teardown and abort() the process via an
// uncaught ThreadSafeFunction throw. Draining first — waiting for each onExit to
// fire and remove the pty from `ptys` — leaves nothing to fire during teardown.
// A child that ignores SIGHUP (e.g. a running claude/vim) is escalated to
// SIGKILL after 5s so quitting/updating can't hang. Used both by the in-app
// update flow and by `before-quit`, so EVERY quit path (Cmd+Q, the deploy
// script's `osascript quit`, …) drains safely.
export async function drain(): Promise<void> {
  const entries = [...ptys.values()]
  if (entries.length === 0) return
  isDrainStarted = true
  await Promise.all(
    entries.map(
      (p) =>
        new Promise<void>((resolve) => {
          let done = false
          let timer: NodeJS.Timeout | undefined
          const finish = () => {
            if (done) return
            done = true
            clearTimeout(timer)
            resolve()
          }
          // onExit already removes the pty from `ptys`; we just await it here.
          try {
            p.onExit(finish)
          } catch {
            finish()
            return
          }
          timer = setTimeout(() => {
            try {
              p.kill('SIGKILL')
            } catch {
              /* already gone */
            }
            // Give the forced kill a brief moment to fire onExit, then resolve.
            setTimeout(finish, 250)
          }, 5000)
          try {
            p.kill()
          } catch {
            finish()
          }
        })
    )
  )
}
