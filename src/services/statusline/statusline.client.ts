import { Channel } from '../channels.client'
import { BaseClient } from '../base.client'

// Statusline integration IPC (install/uninstall the bridge, read per-pane context usage).
class StatuslineClient extends BaseClient {
  status = () => this.call(Channel.Statusline.Status)
  install = () => this.call(Channel.Statusline.Install)
  uninstall = () => this.call(Channel.Statusline.Uninstall)
  read = (stableIds: string[]) => this.call(Channel.Statusline.Read, { stableIds })
  remove = (stableId: string) => this.send(Channel.Statusline.Remove, { stableId })
}

export const statuslineClient = new StatuslineClient()
