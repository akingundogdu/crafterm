import { Channel } from '../channels.client'
import { BaseClient } from '../base.client'
import type { ClaudeRealUsageOptions } from './claude.types'

// Claude integration IPC (session detection, status/title/permission, usage).
// Arrow-function fields so call sites can destructure/pass the methods freely.
class ClaudeClient extends BaseClient {
  latestSession = (cwd?: string, since?: number, ofSession?: string) =>
    this.call(Channel.Claude.LatestSession, { cwd, since, ofSession })
  sessionCwd = (sessionId: string) => this.call(Channel.Claude.SessionCwd, { sessionId })
  sessionDates = (sessionIds: string[]) => this.call(Channel.Claude.SessionDates, { sessionIds })
  sessions = () => this.call(Channel.Claude.Sessions)
  sessionTitle = (cwd: string, sessionId: string) => this.call(Channel.Claude.SessionTitle, { cwd, sessionId })
  sessionStatus = (cwd: string, sessionId: string) =>
    this.call(Channel.Claude.SessionStatus, { cwd, sessionId })
  permissionMode = (cwd: string, sessionId: string) =>
    this.call(Channel.Claude.PermissionMode, { cwd, sessionId })
  watchSessions = (cwd: string) => this.call(Channel.Claude.WatchSessions, { cwd })
  onSessionsChanged = (cb: (cwd: string) => void) =>
    this.listen(Channel.Claude.SessionsChanged, (p) => cb(p.cwd))
  onWaitingChanged = (cb: (paneStableId: string, isWaiting: boolean) => void) =>
    this.listen(Channel.Claude.WaitingChanged, (p) => cb(p.paneStableId, p.isWaiting))
  usageSummary = () => this.call(Channel.Claude.UsageSummary)
  realUsage = (opts: ClaudeRealUsageOptions) => this.call(Channel.Claude.RealUsage, opts)
  lastModel = () => this.call(Channel.Claude.LastModel)
}

export const claudeService = new ClaudeClient()
