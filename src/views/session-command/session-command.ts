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
}

// The panes the command goes to: loaded Claude panes that are not working right now.
// A working session is mid-task, so typing into it would interrupt it.
export function idleClaudePaneIds(candidates: SessionCandidate[]): string[] {
  return candidates.filter((c) => c.isClaude && !c.isWorking).map((c) => c.id)
}

// The bytes typed into a session: the command followed by Enter.
export function sessionCommandInput(command: string): string {
  return command + '\r'
}
