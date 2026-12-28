import type { WorkLinkReason } from '@services/work-link/work-link.types'

const failures: Record<WorkLinkReason, string> = {
  off: 'Links from the browser may not start sessions here. Turn it on in Settings → Slack.',
  unknown_project: 'Crafterm does not know which repository the tickets of this project belong to.',
  question_open: 'Crafterm asks whether links may start sessions. Answer that first, then click again in the browser.',
  busy: 'Too many sessions that started by themselves are starting or running. Close one and click again.',
  not_stored: 'Crafterm could not save its state, so nothing was started.',
  window_silent: 'The window did not answer in time. Click again.',
  unknown_repo: 'No project in the sidebar that supports worktrees belongs to the repository of this ticket.',
  worktree_failed: 'The worktree could not be created. Check that the repository can be fetched, and look at the terminal if one was opened.',
  claude_not_started: 'Claude did not start in the new terminal.',
  interrupted: 'Crafterm was closed while the session was starting. Click again in the browser.'
}

export const WorkLink = {
  group: 'Ticket',
  askTitle: 'May links from the browser start sessions?',
  askMessage: (key: string) =>
    `A page in the browser wants Crafterm to start Claude for the ticket ${key}. When you always allow this, every such link starts a session at once, whichever page it is on. You can change it in Settings → Slack.`,
  allow: 'Always allow',
  notNow: 'Not now',
  notStarted: (key: string) => `${key} was not started, see Notifications`,
  failures,
  settings: {
    label: 'Start sessions from ticket links in the browser',
    warning:
      'Any page in the browser can open such a link. It can only name a ticket: Claude then does what that ticket on the PianoPal board says, and stops at the pull request.',
    on: 'Ticket links in the browser start a session here.',
    off: 'Ticket links in the browser start no session here.',
    notStored: 'The settings could not be saved.'
  }
} as const
