import type { PromptState } from './terminal.manager.utils'
import type { BrowserWindow } from 'electron'

// Dependencies the manager can't own itself yet: the main window (created in
// index.ts) and the ZDOTDIR shell-integration state (set up alongside the shim).
// Injected via init() so the manager stays free of window/lifecycle concerns.
export interface TerminalManagerDeps {
  getMainWindow: () => BrowserWindow | null
  isShellIntegrationReady: () => boolean
  getZdotDir: () => string
}

// One pane's live pty for a caller in main that knows only the pane's stable id.
export interface PaneTerminal {
  startedAt: number
  foreground(): string | null // name of the process that reads the keyboard right now
  write(data: string): void
  // Closes an open question with Escape. Not a key of the user, so `prompt` does not count it.
  dismiss(): void
  prompt(): PromptState // what was typed and not submitted, and whether a menu may be open
}
