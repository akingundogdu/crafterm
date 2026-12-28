import { Channel } from '../channels.client'
import { BaseClient } from '../base.client'
import type { WorkLinkFailure, WorkLinkStart } from './work-link.types'

// Work link IPC: links from the browser that start the work on a ticket, and the setting that
// allows them.
class WorkLinkClient extends BaseClient {
  status = () => this.call(Channel.WorkLink.Status)
  setAllowed = (isAllowed: boolean) => this.call(Channel.WorkLink.SetAllowed, { isAllowed })
  answer = (isAllowed: boolean | null) => this.call(Channel.WorkLink.Answer, { isAllowed })
  ready = () => this.call(Channel.WorkLink.Ready)
  prepare = (ref: string, projectPaths: string[]) => this.call(Channel.WorkLink.Prepare, { ref, projectPaths })
  opened = (ref: string, isOk: boolean) => this.call(Channel.WorkLink.Opened, { ref, isOk })
  shown = (ref: string, isPoppedOut: boolean) => this.call(Channel.WorkLink.Shown, { ref, isPoppedOut })
  onAsk = (cb: (link: { key: string }) => void) => this.listen(Channel.WorkLink.Ask, cb)
  onStart = (cb: (start: WorkLinkStart) => void) => this.listen(Channel.WorkLink.Start, cb)
  onReveal = (cb: (target: { paneStableIds: string[] }) => void) => this.listen(Channel.WorkLink.Reveal, cb)
  onFailed = (cb: (failure: WorkLinkFailure) => void) => this.listen(Channel.WorkLink.Failed, cb)
}

export const workLinkService = new WorkLinkClient()
