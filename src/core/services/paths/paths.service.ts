import { app } from 'electron'
import { join } from 'path'
import { homedir, tmpdir } from 'os'
import { env } from '@configs/environment-variables'

// Centralized filesystem path resolution for the main process. Every directory
// the app reads/writes is derived here so IPC handlers and services share one
// source of truth instead of re-deriving paths. Paths stay in main (never the
// renderer); system roots (resourcesPath, __dirname) are resolved against the
// packaged vs. dev layout.

// Packaged app and dev mode keep separate state so dev experiments never clobber
// the installed app's saved sessions/layout. Tests/E2E set CRAFTERM_STATE_DIR to a
// throwaway temp dir so they never touch the real ~/.crafterm (HR-5); the default
// is unchanged when the env var is absent.
export const stateDir = (): string =>
  env.stateDir() || join(homedir(), app.isPackaged ? '.crafterm' : '.crafterm-dev')

export const statePath = (): string => join(stateDir(), 'crafterm-state.json')

// Last-command capture (zsh preexec) + the ZDOTDIR shim that installs it.
export const lastCmdDir = (): string => join(stateDir(), 'last-cmd')

// Live cwd per pane, written by the shim's chpwd hook. Reading this file is a plain
// fs read; it replaces spawning `lsof` on every pane on every poll tick, which was
// the heaviest per-tick cost and got slower as the machine filled with children.
export const paneCwdDir = (): string => join(stateDir(), 'pane-cwd')
export const zdotDir = (): string => join(stateDir(), 'zdotdir')

// Pane -> Claude session id map. A SessionStart hook records each pane's CURRENT
// session id to <stateDir>/claude-session/<CRAFTERM_PANE_ID>. Unlike the launch-
// time `--session-id`, this follows a /clear or compact roll (Claude moves the
// conversation to a new session id), so the sidebar keeps reading the live
// session's title instead of the stale launch-time file.
export const claudeSessionMapDir = (): string => join(stateDir(), 'claude-session')

// Panes whose Claude session is waiting on the user. The waiting hook creates
// <stateDir>/claude-waiting/<CRAFTERM_PANE_ID> when Claude stops or asks for
// input, and removes it once the user answers; main watches the dir so the pane
// can flash while nobody is looking at it.
export const claudeWaitingDir = (): string => join(stateDir(), 'claude-waiting')

// The PM ticket each pane works on: one JSON line in <stateDir>/pm-ticket/<CRAFTERM_PANE_ID>.
// Written by main when the composer opens a ticket's terminal and by Claude's own ticket
// commands; main watches the dir so the pane header can show the key.
export const pmTicketDir = (): string => join(stateDir(), 'pm-ticket')

// Panes whose Claude session asked to be closed: <stateDir>/session-close/<CRAFTERM_PANE_ID>,
// written by the session itself and removed by main as soon as it is read.
export const sessionCloseDir = (): string => join(stateDir(), 'session-close')

// Slack settings (without the token) and the connected sessions; owned by main.
export const slackStatePath = (): string => join(stateDir(), 'slack-sessions.json')

// The prompt of each session that is being started for a job from Slack, until Claude has it.
export const slackJobsDir = (): string => join(stateDir(), 'slack-jobs')

// Whether links from the browser may start sessions, and the ones that did; owned by main.
export const workLinkStatePath = (): string => join(stateDir(), 'work-links.json')

// The prompt of each session that is being started for such a link, until Claude has it.
export const workLinksDir = (): string => join(stateDir(), 'work-links')

// Where the permission hook in ~/.claude/settings.json reaches main. The hook script expects
// this place relative to its own.
export const permissionSocketPath = (): string => join(stateDir(), 'run', 'permission.sock')

// Latest Claude statusline JSON per pane. The statusline bridge (installed as the
// statusLine command in ~/.claude/settings.json) writes <stateDir>/claude-ctx/
// <CRAFTERM_PANE_ID>.json on every refresh; the sidebar reads it for context usage.
export const claudeCtxDir = (): string => join(stateDir(), 'claude-ctx')

// The statusline bridge script with its saved previous command, and the permission hook script.
export const statuslineBinDir = (): string => join(stateDir(), 'bin')

// The user's Claude Code settings file, where the statusLine command is configured.
export const claudeSettingsPath = (): string => join(homedir(), '.claude', 'settings.json')

// Notebook tree root: a free-form folder/.md tree under <stateDir>/notebooks.
export const notebooksDir = (): string => join(stateDir(), 'notebooks')

// Images pasted into the agent composer land here. Deliberately under the OS temp
// dir and NOT the state dir: the file only has to outlive the Claude session that
// reads it back off the prompt, and no project/worktree gets polluted with it.
export const pastedImagesDir = (): string => join(tmpdir(), 'crafterm-pasted-images')

// Monotonic build counter file (<stateDir>/build-counter.json).
export const buildCounterPath = (): string => join(stateDir(), 'build-counter.json')

// Bundled runtime assets ship via extraResources when packaged and resolve from
// process.resourcesPath; in dev they read from the repo's resources/ dir.
export const runtimeDir = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, 'runtime')
    : join(__dirname, '../../src/resources/runtime')

export const soundsDir = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, 'sounds')
    : join(__dirname, '../../src/resources/sounds')

// monaco-themes theme JSONs ship via extraResources when packaged; in dev they
// read from node_modules.
export const monacoThemesDir = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, 'monaco-themes')
    : join(__dirname, '../../node_modules/monaco-themes/themes')
