// The link between a pane and its PM ticket: the content of <stateDir>/pm-ticket/<pane id>.
export interface PmTicketLink {
  key: string
  taskId: string
  projectId: string
  release: string | null
}

// A ticket the headless Claude run created. `title` is the English title, `slug` a raw
// branch suffix (the renderer sanitizes it like any other slug).
export interface PmTicket extends PmTicketLink {
  title: string
  slug: string
}

export interface PmTicketCreateRequest {
  cwd: string // the project's path
  request: string // the full typed text plus the attachment paths
  title: string
  projectKey: string // the project's issue key prefix
  base: string
  ref: string // the Daily Plan task id, stable across retries
  retrySince: string | null // ISO time just before the first try, on a retry only
}

export type PmTicketFailureReason =
  | 'invalid_request' // the project key cannot be a ticket prefix
  | 'project_path' // the project's folder is gone
  | 'spawn_failed' // the shell could not start
  | 'timeout'
  | 'command_not_found' // no claude on the shell's PATH
  | 'exit_code'
  | 'bad_output' // no usable JSON result on stdout
  | 'claude_error' // Claude reported is_error
  | 'not_created' // the run answered ok: false
  | 'invalid_ticket' // a result with a wrong key, id, title or slug

export type PmTicketResult =
  | { ok: true; ticket: PmTicket }
  | { ok: false; reason: PmTicketFailureReason; message: string }
