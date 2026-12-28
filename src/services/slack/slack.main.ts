import { statSync } from 'fs'
import { join } from 'path'
import { BrowserWindow } from 'electron'
import { Channel } from '@services/channels.main'
import type { EvtChannel, PayloadArgs } from '@services/channels'
import { BaseService } from '@services/base.service'
import { findTranscript, readHead, scanWaitingDir } from '@services/claude/claude.utils'
import { PaneService } from '@services/pane/pane.service'
import {
  claudeSessionMapDir,
  claudeSettingsPath,
  claudeWaitingDir,
  permissionSocketPath,
  runtimeDir,
  slackStatePath,
  stateDir,
  statuslineBinDir
} from '@core/services/paths/paths.service'
import { deleteSecret, getSecret, hasSecret, setSecret } from '@core/services/secrets/secrets.service'
import { MAIN_ONLY_SECRET_ID } from '@core/services/secrets/secrets.utils'
import * as terminal from '@core/services/terminal.manager/terminal.manager.service'
import { SlackApi } from './slack-api.service'
import { removeOtherPrompts, removePrompt, writePrompt } from './slack-job-prompt.service'
import { placeForJob } from './slack-job-repo.service'
import type { SlackJobDeps } from './slack-job.service'
import { installHook, uninstallHook, writeHookScript, type PermissionHookPaths } from './slack-permission-hook.service'
import { PermissionSocket } from './slack-permission-socket.service'
import { isBotToken } from './slack-store.service'
import { entrypointOf } from './slack-transcript.utils'
import { SlackService } from './slack.service'
import type { SlackOtherSessions, SlackSessionCount, SlackSettingsError, SlackSettingsResult, SlackTicketPanes } from './slack.types'

const TOKEN_KEY = 'bot-token'

const secretsDir = (): string => join(stateDir(), 'secrets')
const readToken = (): string | null => getSecret(secretsDir(), MAIN_ONLY_SECRET_ID, TOKEN_KEY) || null

const hookPaths = (): PermissionHookPaths => ({
  settingsPath: claudeSettingsPath(),
  binDir: statuslineBinDir(),
  scriptSource: join(runtimeDir(), 'templates', 'slack-permission-hook.sh.tmpl')
})

const jobs: SlackJobDeps = {
  writePrompt,
  removePrompt,
  removeOtherPrompts,
  open: (start) => terminal.sendToRenderer(Channel.Slack.JobStart, start),
  place: placeForJob
}

function isInteractive(sessionId: string): boolean | null {
  const path = findTranscript(sessionId)
  const entrypoint = path && entrypointOf(readHead(path, 256 * 1024))
  return entrypoint ? entrypoint === 'cli' : null
}

// Slack IPC adapter (slack:*). Wires the bridge to the real terminal, transcript files and
// secrets. The token comes in through SetToken and never goes out again: every answer says
// only whether one is stored.
export class SlackController extends BaseService {
  readonly name = 'slack'
  private readonly panes = new PaneService()
  private readonly service = new SlackService({
    statePath: slackStatePath,
    api: new SlackApi(readToken),
    hasToken: () => hasSecret(secretsDir(), MAIN_ONLY_SECRET_ID, TOKEN_KEY),
    terminal: terminal.terminalOfPane,
    session: (paneStableId) => this.sessionOf(paneStableId),
    transcriptPath: findTranscript,
    isInteractive,
    waitingSince: (paneStableId) => scanWaitingDir(claudeWaitingDir()).get(paneStableId) ?? null,
    isShuttingDown: terminal.isDraining,
    jobs,
    onChange: (status) => this.broadcast(Channel.Slack.Changed, status),
    onFailure: (failure) => this.broadcast(Channel.Slack.Failed, failure),
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  })

  private readonly permissions = new PermissionSocket((call) => this.service.permissionAsked(call))

  register(): void {
    this.handle(Channel.Slack.Status, () => this.service.status())
    this.handle(Channel.Slack.Configure, (config) => this.service.configure(config))
    this.handle(Channel.Slack.SetToken, ({ token }) => this.setToken(token))
    this.handle(Channel.Slack.RemoveToken, () => this.removeToken())
    this.handle(Channel.Slack.SetPermissionAnswers, ({ isOn }) => this.setPermissionAnswers(isOn === true))
    this.handle(Channel.Slack.SetJobStarts, ({ isOn }) => this.setJobStarts(isOn === true))
    this.handle(Channel.Slack.PrepareJob, ({ id, projectPaths, statuses }) =>
      this.service.prepareJob(id, projectPaths, statuses)
    )
    this.handle(Channel.Slack.JobOpened, ({ id, isOk }) => this.service.jobOpened(id, isOk))
    this.handle(Channel.Slack.Test, () => this.service.test())
    this.handle(Channel.Slack.Connect, ({ paneStableId, title }) => this.service.connect(paneStableId, title))
    this.handle(Channel.Slack.Disconnect, ({ paneStableId }) => this.service.disconnect(paneStableId))
    this.service.start()
    if (this.service.status().isAnsweringPermissions) this.resumePermissions()
  }

  // For closing a session (session-close.main.ts), which waits for its thread.
  transcriptOf(paneStableId: string): string | null {
    return this.service.transcriptOf(paneStableId)
  }

  isSettled(paneStableId: string): boolean {
    return this.service.isSettled(paneStableId)
  }

  sessionClosed(paneStableId: string): void {
    void this.service.sessionClosed(paneStableId)
  }

  // For the links from the browser (work-link.main.ts): both sides share the limits, and start a
  // ticket once.
  jobSessions(): SlackSessionCount {
    return this.service.jobSessions()
  }

  jobPanes(ticket: string): SlackTicketPanes {
    return this.service.jobPanes(ticket)
  }

  heed(others: SlackOtherSessions): void {
    this.service.heed(others)
  }

  // The switch was left on: open the socket again, and bring the script up to this version.
  private resumePermissions(): void {
    try {
      writeHookScript(hookPaths())
    } catch {
      console.warn('[slack] permission hook failed: script_not_written')
    }
    void this.permissions.start(permissionSocketPath())
  }

  private async setPermissionAnswers(isOn: boolean): Promise<SlackSettingsResult> {
    const error = isOn ? await this.startPermissions() : this.stopPermissions()
    if (!error) return { ok: true }
    if (isOn) this.stopPermissions()
    console.warn(`[slack] permission switch failed: ${error}`)
    return { ok: false, error }
  }

  private async startPermissions(): Promise<SlackSettingsError | null> {
    if (!this.service.status().hasToken) return 'no_token'
    if (!(await this.permissions.start(permissionSocketPath()))) return 'permission_socket'
    return installHook(hookPaths()) ?? (this.service.setPermissionAnswers(true) ? null : 'not_stored')
  }

  // Off at once, whatever becomes of the entry in Claude's settings.
  private stopPermissions(): SlackSettingsError | null {
    this.service.setPermissionAnswers(false)
    this.permissions.stop()
    return uninstallHook(hookPaths())
  }

  private setJobStarts(isOn: boolean): SlackSettingsResult {
    if (isOn && !this.service.status().hasToken) return { ok: false, error: 'no_token' }
    return this.service.setJobStarts(isOn) ? { ok: true } : { ok: false, error: 'not_stored' }
  }

  private setToken(value: string): SlackSettingsResult {
    const token = String(value).trim()
    if (!isBotToken(token)) return { ok: false, error: 'invalid_token' }
    if (!setSecret(secretsDir(), MAIN_ONLY_SECRET_ID, TOKEN_KEY, token).ok) return { ok: false, error: 'not_stored' }
    this.service.tokenChanged()
    return { ok: true }
  }

  // Every session is disconnected first, while the token can still post the closing lines.
  private async removeToken(): Promise<SlackSettingsResult> {
    const { ok } = await this.service.withoutConnections(() =>
      deleteSecret(secretsDir(), MAIN_ONLY_SECRET_ID, TOKEN_KEY)
    )
    if (!ok) return { ok: false, error: 'not_stored' }
    this.service.setJobStarts(false)
    this.service.tokenChanged()
    return this.setPermissionAnswers(false)
  }

  private sessionOf(paneStableId: string): { id: string; at: number } | null {
    const id = this.panes.readClaudeSessionId(paneStableId)
    if (!id) return null
    try {
      return { id, at: statSync(join(claudeSessionMapDir(), paneStableId)).mtimeMs }
    } catch {
      return null
    }
  }

  private broadcast<C extends EvtChannel>(channel: C, ...args: PayloadArgs<C>): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue
      this.emit(win.webContents, channel, ...args)
    }
  }

  dispose(): void {
    this.service.dispose()
    this.permissions.stop()
  }
}
