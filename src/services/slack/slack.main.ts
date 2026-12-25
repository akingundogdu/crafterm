import { statSync } from 'fs'
import { join } from 'path'
import { BrowserWindow } from 'electron'
import { Channel } from '@services/channels.main'
import type { EvtChannel, PayloadArgs } from '@services/channels'
import { BaseService } from '@services/base.service'
import { findTranscript, readHead, scanWaitingDir } from '@services/claude/claude.utils'
import { PaneService } from '@services/pane/pane.service'
import { claudeSessionMapDir, claudeWaitingDir, slackStatePath, stateDir } from '@core/services/paths/paths.service'
import { deleteSecret, getSecret, hasSecret, setSecret } from '@core/services/secrets/secrets.service'
import { MAIN_ONLY_SECRET_ID } from '@core/services/secrets/secrets.utils'
import * as terminal from '@core/services/terminal.manager/terminal.manager.service'
import { SlackApi } from './slack-api.service'
import { isBotToken } from './slack-store.service'
import { entrypointOf } from './slack-transcript.utils'
import { SlackService } from './slack.service'
import type { SlackSettingsResult } from './slack.types'

const TOKEN_KEY = 'bot-token'

const secretsDir = (): string => join(stateDir(), 'secrets')
const readToken = (): string | null => getSecret(secretsDir(), MAIN_ONLY_SECRET_ID, TOKEN_KEY) || null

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
    onChange: (status) => this.broadcast(Channel.Slack.Changed, status),
    onFailure: (failure) => this.broadcast(Channel.Slack.Failed, failure),
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  })

  register(): void {
    this.handle(Channel.Slack.Status, () => this.service.status())
    this.handle(Channel.Slack.Configure, (config) => this.service.configure(config))
    this.handle(Channel.Slack.SetToken, ({ token }) => this.setToken(token))
    this.handle(Channel.Slack.RemoveToken, () => this.removeToken())
    this.handle(Channel.Slack.Test, () => this.service.test())
    this.handle(Channel.Slack.Connect, ({ paneStableId, title }) => this.service.connect(paneStableId, title))
    this.handle(Channel.Slack.Disconnect, ({ paneStableId }) => this.service.disconnect(paneStableId))
    this.service.start()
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
    this.service.tokenChanged()
    return { ok: true }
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
  }
}
