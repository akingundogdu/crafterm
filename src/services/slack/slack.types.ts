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
  isStartingJobs: boolean // jobs from @pianopal start sessions here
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

export type SlackJobRepo = 'Musicpal-Inc/pianopal' | 'Musicpal-Inc/pianopal-swift'

// A message of the owner that asks for work.
export interface SlackJobSource {
  channel: string
  ts: string
  threadTs: string | null // when it stands in a thread
}

// What a job of @pianopal says: where the owner's message is, in which repository to work, and
// which ticket the task has.
export interface SlackJobPointer {
  id: string
  source: SlackJobSource
  confirmTs: string | null // a later message of the owner that sends the task to Crafterm
  repo: SlackJobRepo
  expiresAt: number // unix seconds
  ticket: string | null // the key of the task's ticket on the PianoPal board
}

// A job with what Crafterm itself read in Slack.
export interface SlackJob extends SlackJobPointer {
  ownerId: string
  sourceText: string // as Slack returned it, to see later that it is still the same
  request: string
  confirmation: { text: string; request: string } | null
  title: string
  branch: string // named by Crafterm
  merges: boolean // the owner's text asks to merge; otherwise the work stops at the pull request
  ownerContext: string[] // what the owner wrote in the thread before the source
  ownerLater: string[] // and after it, without the confirming message
  references: string[] // keys of Sentry issues and tickets that the thread names
  permalink: string | null
}

export type SlackJobReason =
  | 'off'
  | 'expired'
  | 'malformed'
  | 'not_owner'
  | 'source_unreadable'
  | 'already_used'
  | 'ticket_open' // a session that a link in the browser started works on its ticket
  | 'unknown_repo'
  | 'busy'
  | 'worktree_failed'
  | 'claude_not_started'
  | 'connect_failed'
  | 'interrupted'

export type SlackJobStatus =
  | { state: 'accepted' }
  | { state: 'started'; merges: boolean }
  | { state: 'failed'; reason: SlackJobReason }
export type SlackJobOutcome = Exclude<SlackJobStatus, { state: 'accepted' }>

// What is kept of a job on disk, so that it is never started twice. No text of it.
export interface SlackJobRecord {
  id: string
  ts: string // of the job's message, and so of its thread
  channelId: string
  sourceKeys: string[] // channel and timestamp of the owner's messages: one job each
  paneStableId: string
  ticket: string | null // the key of its ticket, if the job named one
  merges: boolean
  state: 'accepting' | 'starting' | 'running' | 'done'
  at: number
  owed: SlackJobOutcome | null // the final status, until the thread has it
}

// What the window needs to open a job's session.
export interface SlackJobStart {
  id: string
  branch: string
  title: string
  paneStableId: string
  promptFile: string
}

export interface SlackJobPlace {
  path: string // the project's checkout
  base: string // the commit the worktree starts from
  statusId?: string // the work status that the owner's message names, if it names one
}

// How many sessions were started without the user, for the limits on them.
export interface SlackSessionCount {
  starting: number
  running: number
}

// The sessions that something else than Slack starts, as far as jobs have to know of them.
export interface SlackOtherSessions {
  sessions: () => SlackSessionCount
  isTicketOpen: (ticket: string) => boolean // a session of it starts or runs
}

// Where the sessions of the jobs with a ticket are.
export interface SlackTicketPanes {
  starting: string[]
  running: string[]
}

// A configured work status, by which main reads that name.
export interface SlackJobStatusTitle {
  id: string
  title: string
}

export interface SlackSavedState {
  config: SlackConfig
  isAnsweringPermissions: boolean
  isStartingJobs: boolean
  connections: SlackConnection[]
  jobs: SlackJobRecord[]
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
  status?: { id: string; state: string } // of a job, from the message metadata
}

// A message that a job points to, or one of its thread.
export interface SlackSourceMessage extends SlackMessage {
  threadTs?: string
  editedTs?: string
  isByApp: boolean // written by a bot, or by an app in somebody's name
  texts: string[] // every text in it, attachments and blocks included
}

// A message of the channel itself, with what matters for a job.
export interface SlackChannelMessage {
  ts: string
  user?: string
  subtype?: string
  isRoot: boolean
  job?: unknown // the payload of a job's metadata, not checked yet
}

export interface SlackThread {
  channelId: string
  ts: string
}

export interface SlackReply {
  ts: string
  user: string
  text: string
  hasFile?: boolean
}
