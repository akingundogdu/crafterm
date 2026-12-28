import { app } from 'electron'
import { Channel } from '@services/channels.main'
import { BaseService } from '@services/base.service'
import { panesOfTicket } from '@services/pm-ticket/pm-ticket.service'
import { removeOtherPrompts, removePrompt, writePrompt } from '@services/slack/slack-job-prompt.service'
import { placeForJob } from '@services/slack/slack-job-repo.service'
import type { SlackController } from '@services/slack/slack.main'
import { Events } from '@core/events/events'
import { pmTicketDir, workLinkStatePath, workLinksDir } from '@core/services/paths/paths.service'
import * as terminal from '@core/services/terminal.manager/terminal.manager.service'
import { WorkLinks } from './work-link.service'

export interface MainWindowAccess {
  getMain: () => { webContents: object } | null
  create: () => void
  show: () => void
}

// Work link IPC adapter (workLink:*), and the receiver of crafterm:// addresses. Wires the links
// to the main window, the real terminals and the files.
export class WorkLinkController extends BaseService {
  readonly name = 'workLink'
  private readyContents: object | null = null // of the window that listens
  private readonly service: WorkLinks

  constructor(slack: Pick<SlackController, 'jobSessions' | 'jobPanes' | 'heed'>, windows: MainWindowAccess) {
    super()
    this.service = new WorkLinks({
      statePath: workLinkStatePath,
      window: {
        isReady: () => this.readyContents !== null && windows.getMain()?.webContents === this.readyContents,
        open: () => {
          if (!windows.getMain()) windows.create()
        },
        show: windows.show,
        ask: (link) => terminal.sendToRenderer(Channel.WorkLink.Ask, link),
        start: (start) => terminal.sendToRenderer(Channel.WorkLink.Start, start),
        reveal: (paneStableIds) => terminal.sendToRenderer(Channel.WorkLink.Reveal, { paneStableIds }),
        failed: (failure) => terminal.sendToRenderer(Channel.WorkLink.Failed, failure)
      },
      writePrompt: (paneStableId, prompt) => writePrompt(paneStableId, prompt, workLinksDir()),
      removePrompt: (paneStableId) => removePrompt(paneStableId, workLinksDir()),
      removeAllPrompts: () => removeOtherPrompts([], workLinksDir()),
      place: placeForJob,
      terminal: terminal.terminalOfPane,
      linkedPanes: (key) => panesOfTicket(pmTicketDir(), key),
      slackSessions: () => slack.jobSessions(),
      slackPanes: (key) => slack.jobPanes(key),
      isShuttingDown: terminal.isDraining,
      now: Date.now
    })
    slack.heed(this.service)
  }

  register(): void {
    this.handle(Channel.WorkLink.Status, () => this.service.status())
    this.handle(Channel.WorkLink.SetAllowed, ({ isAllowed }) => this.service.setAllowed(isAllowed === true))
    this.handle(Channel.WorkLink.Answer, ({ isAllowed }) =>
      this.service.answer(typeof isAllowed === 'boolean' ? isAllowed : null)
    )
    this.handle(Channel.WorkLink.Ready, (_req, event) => {
      this.readyContents = event.sender
      this.service.windowReady()
    })
    this.handle(Channel.WorkLink.Prepare, ({ ref, projectPaths }) => this.service.prepare(ref, projectPaths))
    this.handle(Channel.WorkLink.Opened, ({ ref, isOk }) => this.service.opened(ref, isOk))
    this.handle(Channel.WorkLink.Shown, ({ ref, isPoppedOut }) => this.service.shown(ref, isPoppedOut === true))
    this.service.start()
    // Listens from the first moment: the address that starts the app comes before it is ready.
    app.on(Events.App.OpenUrl, (event, address) => {
      event.preventDefault()
      void app.whenReady().then(() => this.service.open(address))
    })
  }

  dispose(): void {
    this.service.dispose()
  }
}
