import { Channel } from '../channels.client'
import { BaseClient } from '../base.client'
import type { SessionCloseTab } from './session-close.types'

// A Claude session asked to be closed: main says which pane, the window asks what to do.
class SessionCloseClient extends BaseClient {
  onClose = (cb: (paneStableId: string) => void) =>
    this.listen(Channel.SessionClose.Close, ({ paneStableId }) => cb(paneStableId))
  decide = (tab: SessionCloseTab) => this.call(Channel.SessionClose.Decide, tab)
}

export const sessionCloseService = new SessionCloseClient()
