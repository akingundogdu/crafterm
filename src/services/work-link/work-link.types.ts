import type { SlackJobPlace } from '@services/slack/slack.types'

// What a link from the browser names: a ticket of the PianoPal board. The ref is the panel's own
// id of the click; it only connects the logs, and makes sure that a link counts once.
export interface WorkLink {
  ref: string
  key: string
}

// Why an address was dropped without a word on screen.
export type WorkLinkDrop =
  | 'bad_address'
  | 'bad_key'
  | 'bad_ref'
  | 'known_ref'
  | 'already_starting'
  | 'just_shown' // the ticket's session was shown a moment ago
  | 'just_told' // so was the message
  | 'question_open' // the question for this ticket waits for its answer
  | 'declined'
  | 'put_off' // the question was closed without an answer
  | 'quitting'

// Why no session was started. The user is told.
export type WorkLinkReason =
  | 'off'
  | 'unknown_project'
  | 'question_open' // the question whether links may start sessions waits, for another ticket
  | 'busy'
  | 'not_stored'
  | 'window_silent' // the window never took the link
  | 'unknown_repo' // no checkout of the repository in the sidebar
  | 'worktree_failed'
  | 'claude_not_started'
  | 'interrupted'

export interface WorkLinkFailure {
  key: string
  reason: WorkLinkReason
}

// What is kept of a link on disk, so that it never starts a second session.
export interface WorkLinkRecord extends WorkLink {
  paneStableId: string
  state: 'starting' | 'running' | 'done'
  at: number
}

export interface WorkLinkSavedState {
  isAllowed: boolean | null // null until the user was asked
  links: WorkLinkRecord[]
}

export interface WorkLinkStatus {
  isAllowed: boolean
}

// Offered to the window: show the ticket's open session, or ask main for a place for a new one.
export interface WorkLinkStart {
  ref: string
  paneStableIds: string[] // where a session of this ticket may be open
}

// Everything the window needs to open the session.
export interface WorkLinkPlace extends Pick<SlackJobPlace, 'path' | 'base'> {
  branch: string
  title: string
  paneStableId: string
  promptFile: string
}
