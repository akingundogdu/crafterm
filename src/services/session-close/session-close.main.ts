import { Channel } from '@services/channels.main'
import { BaseService } from '@services/base.service'
import { scanWaitingDir } from '@services/claude/claude.utils'
import type { SlackController } from '@services/slack/slack.main'
import { claudeWaitingDir, sessionCloseDir } from '@core/services/paths/paths.service'
import * as terminal from '@core/services/terminal.manager/terminal.manager.service'
import { SessionCloseService } from './session-close.service'

type SlackSessions = Pick<SlackController, 'transcriptOf' | 'isSettled' | 'sessionClosed'>

// Session close adapter (sessionClose:*). Wires the request files to the real terminals, the
// Slack bridge and the main window, which owns the tabs.
export class SessionCloseController extends BaseService {
  readonly name = 'sessionClose'
  private readonly service: SessionCloseService

  constructor(slack: SlackSessions) {
    super()
    this.service = new SessionCloseService({
      dir: sessionCloseDir,
      terminal: terminal.terminalOfPane,
      isBusy: terminal.isPaneBusy,
      waitingSince: (paneStableId) => scanWaitingDir(claudeWaitingDir()).get(paneStableId) ?? null,
      transcriptPath: (paneStableId) => slack.transcriptOf(paneStableId),
      isSlackSettled: (paneStableId) => slack.isSettled(paneStableId),
      endSlack: (paneStableId) => slack.sessionClosed(paneStableId),
      askWindow: (paneStableId) => terminal.sendToRenderer(Channel.SessionClose.Close, { paneStableId }),
      isShuttingDown: terminal.isDraining,
      now: Date.now
    })
  }

  register(): void {
    this.handle(Channel.SessionClose.Decide, (tab) => this.service.decide(tab))
    this.service.start()
  }

  dispose(): void {
    this.service.dispose()
  }
}
