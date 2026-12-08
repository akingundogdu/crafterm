import type { SessionCommand } from '@views/types/types'

// The "send a command to every Claude session" setting (sidebar ⋯ menu). Pure: no
// settings or pane imports, so the defaults can be used from state.ts and the rules
// can be unit-tested.

export const DEFAULT_SESSION_COMMAND: SessionCommand = { title: 'Compact all sessions', command: '/compact' }

// Validates a saved session command. Each field must be a non-empty string once trimmed;
// a missing or invalid field falls back to its default.
export function parseSessionCommand(raw: unknown): SessionCommand {
  const r: Record<string, unknown> = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const title = typeof r.title === 'string' ? r.title.trim() : ''
  const command = typeof r.command === 'string' ? r.command.trim() : ''
  return {
    title: title || DEFAULT_SESSION_COMMAND.title,
    command: command || DEFAULT_SESSION_COMMAND.command
  }
}

export interface SessionCandidate {
  id: string
  isClaude: boolean
  isWorking: boolean
  // The Claude session state polled from its JSONL; undefined while unknown.
  claudeStatus?: 'in-progress' | 'question' | 'idle'
}

// The panes the command goes to: loaded Claude panes whose session is known to be
// idle and whose terminal is not busy. A working session is mid-task, and a session
// waiting on a question or permission prompt would take the Enter as an answer.
export function idleClaudePaneIds(candidates: SessionCandidate[]): string[] {
  return candidates.filter((c) => c.isClaude && !c.isWorking && c.claudeStatus === 'idle').map((c) => c.id)
}

// The bytes typed into a session: the command followed by Enter.
export function sessionCommandInput(command: string): string {
  return command + '\r'
}
