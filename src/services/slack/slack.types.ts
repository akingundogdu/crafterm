// Slack session bridge data models, shared by main and the renderer. The bot token is in
// none of them: it never leaves the main process.

export type SlackFailureReason =
  | 'not_configured' // the token, the channel or the member ID is missing
  | 'invalid_auth'
  | 'missing_scope'
  | 'not_in_channel'
  | 'channel_not_found'
  | 'channel_archived'
  | 'restricted' // the workspace does not let the bot post there
  | 'thread_not_found'
  | 'rate_limited'
  | 'network'
  | 'slack_error' // any other error code from Slack
  | 'no_claude' // Claude is not in the pane's foreground
  | 'no_session' // the SessionStart hook recorded no session for this pane
  | 'no_transcript' // the session has no transcript file yet
  | 'nested_session' // a `claude -p` run inside the pane's session was recorded in its place
  | 'transcript_gone' // the transcript of a connected session was deleted
  | 'storage' // the bridge's state file could not be written

export type SlackResult = { ok: true } | { ok: false; reason: SlackFailureReason }

export type SlackSettingsError =
  | 'invalid_token'
  | 'invalid_channel'
  | 'invalid_owner'
  | 'not_stored'
  | 'no_token' // the permission switch needs one
  | 'permission_socket' // the socket for the permission hook could not be opened
  | 'claude_settings_broken' // ~/.claude/settings.json is not valid; it was left as it is
  | 'claude_settings_failed' // it could not be read or written
export type SlackSettingsResult = { ok: true } | { ok: false; error: SlackSettingsError }

export interface SlackConfig {
  channelId: string
  ownerId: string // the only Slack member whose replies reach a session
}

export interface SlackStatus extends SlackConfig {
  hasToken: boolean
  isReady: boolean // token, channel and owner are all set
  isAnsweringPermissions: boolean // permission prompts may be answered in the thread
  connectedPaneIds: string[] // stable pane ids
  pausedPaneIds: string[] // those of them whose Claude session is not open right now
}

export interface SlackFailure {
  paneStableId: string
  reason: SlackFailureReason
}

// 'mac' covers a cancelled prompt too: the hook only sees that its dialog is gone.
export type SlackPermissionOutcome = 'allowed' | 'denied' | 'mac' | 'closed'

// A permission request the thread was asked about and not yet told the outcome of.
export interface SlackPermissionRequest {
  id: string
  number: number // what the thread calls it
  ts: string | null // of its message, once that was read back
  outcome: SlackPermissionOutcome | null // null while it is open
}

// One connected session, as saved on disk. It holds ids and positions, never message text.
export interface SlackConnection {
  paneStableId: string
  sessionId: string
  channelId: string
  threadTs: string
  lastSeenTs: string // newest thread message that needs no more handling
  offset: number // transcript bytes whose text is already posted
  lastPostedKey: string | null
  inflightKey: string | null // a post whose outcome is not known yet
  questionId: string | null // last question posted (tool_use id)
  permissionId: string | null // last permission notice (tool_use id)
  queuedTs: string | null // newest reply the "queued" notice covers
  toldHolds: string[] // the reasons the thread knows for that reply
  permissionRequests: SlackPermissionRequest[]
  permissionCount: number // the number of the last request
  handledTs: string[] // replies after lastSeenTs that are no prompt and need no more handling
  aliveAt: number // when the session was last seen running; an old connection expires
}

export interface SlackSavedState {
  config: SlackConfig
  isAnsweringPermissions: boolean
  connections: SlackConnection[]
}

// A thread message as Slack returns it (only the fields the bridge reads).
export interface SlackMessage {
  ts: string
  text: string
  user?: string
  botId?: string
  subtype?: string
  hasFile?: boolean
  key?: string // the bridge's own message key, from the message metadata
}

export interface SlackReply {
  ts: string
  user: string
  text: string
  hasFile?: boolean
}
