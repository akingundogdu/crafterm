import { BrowserWindow } from 'electron'
import { Channel } from '@services/channels.main'
import { BaseService } from '@services/base.service'
import { pmTicketDir } from '@core/services/paths/paths.service'
import { PmTicketService } from './pm-ticket.service'
import type { PmTicketLink } from './pm-ticket.types'

// PM ticket IPC adapter (pmTicket:*). Thin: maps each channel to a PmTicketService method
// and forwards link file changes to every window.
export class PmTicketController extends BaseService {
  readonly name = 'pmTicket'
  private readonly service = new PmTicketService()

  register(): void {
    this.handle(Channel.PmTicket.Create, (req) => this.service.create(req))
    this.handle(Channel.PmTicket.WriteLink, ({ paneStableId, link }) =>
      this.service.writeLink(pmTicketDir(), paneStableId, link)
    )
    this.handle(Channel.PmTicket.ReadLinks, ({ paneStableIds }) =>
      this.service.readLinks(pmTicketDir(), paneStableIds)
    )
    this.service.watchLinks(pmTicketDir(), (paneStableId, link) => this.broadcast(paneStableId, link))
  }

  private broadcast(paneStableId: string, link: PmTicketLink | null): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue
      this.emit(win.webContents, Channel.PmTicket.LinkChanged, { paneStableId, link })
    }
  }

  dispose(): void {
    this.service.dispose()
  }
}
