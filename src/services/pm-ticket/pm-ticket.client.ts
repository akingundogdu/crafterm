import { Channel } from '../channels.client'
import { BaseClient } from '../base.client'
import type { PmTicketCreateRequest, PmTicketLink } from './pm-ticket.types'

// PM ticket IPC: create a ticket with a headless Claude run, and read, write and follow
// the link files that tie a pane to its ticket.
class PmTicketClient extends BaseClient {
  create = (req: PmTicketCreateRequest) => this.call(Channel.PmTicket.Create, req)
  writeLink = (paneStableId: string, link: PmTicketLink) =>
    this.call(Channel.PmTicket.WriteLink, { paneStableId, link })
  readLinks = (paneStableIds: string[]) => this.call(Channel.PmTicket.ReadLinks, { paneStableIds })
  onLinkChanged = (cb: (paneStableId: string, link: PmTicketLink | null) => void) =>
    this.listen(Channel.PmTicket.LinkChanged, (p) => cb(p.paneStableId, p.link))
}

export const pmTicketService = new PmTicketClient()
