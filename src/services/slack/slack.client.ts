import { Channel } from '../channels.client'
import { BaseClient } from '../base.client'
import type { SlackConfig, SlackFailure, SlackJobStart, SlackJobStatusTitle, SlackStatus } from './slack.types'

// Slack session bridge IPC: settings, the connection check, and connecting a pane's Claude
// session to a thread. The bot token can be set but never read back.
class SlackClient extends BaseClient {
  status = () => this.call(Channel.Slack.Status)
  configure = (config: SlackConfig) => this.call(Channel.Slack.Configure, config)
  setToken = (token: string) => this.call(Channel.Slack.SetToken, { token })
  removeToken = () => this.call(Channel.Slack.RemoveToken)
  setPermissionAnswers = (isOn: boolean) => this.call(Channel.Slack.SetPermissionAnswers, { isOn })
  setJobStarts = (isOn: boolean) => this.call(Channel.Slack.SetJobStarts, { isOn })
  prepareJob = (id: string, projectPaths: string[], statuses: SlackJobStatusTitle[]) =>
    this.call(Channel.Slack.PrepareJob, { id, projectPaths, statuses })
  jobOpened = (id: string, isOk: boolean) => this.call(Channel.Slack.JobOpened, { id, isOk })
  test = () => this.call(Channel.Slack.Test)
  connect = (paneStableId: string, title: string) => this.call(Channel.Slack.Connect, { paneStableId, title })
  disconnect = (paneStableId: string) => this.call(Channel.Slack.Disconnect, { paneStableId })
  onChanged = (cb: (status: SlackStatus) => void) => this.listen(Channel.Slack.Changed, cb)
  onFailed = (cb: (failure: SlackFailure) => void) => this.listen(Channel.Slack.Failed, cb)
  onJobStart = (cb: (start: SlackJobStart) => void) => this.listen(Channel.Slack.JobStart, cb)
}

export const slackService = new SlackClient()
