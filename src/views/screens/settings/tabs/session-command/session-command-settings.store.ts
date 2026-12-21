import { settings } from '@views/state/spine'
import { persistence } from '@repositories/persistence.service'

// The values the session-command fields show: the saved menu title and command.
export function sessionCommandValues(): { title: string; command: string } {
  return { title: settings.sessionCommand.title, command: settings.sessionCommand.command }
}

// Saves the menu title. An emptied field keeps the saved title, since the menu item needs
// one. Returns the value the field should show.
export function setSessionCommandTitle(raw: string): string {
  const title = raw.trim()
  if (title) {
    settings.sessionCommand = { ...settings.sessionCommand, title }
    persistence.save()
  }
  return settings.sessionCommand.title
}

// Saves the command sent to the sessions. An emptied field keeps the saved command.
// Returns the value the field should show.
export function setSessionCommandCommand(raw: string): string {
  const command = raw.trim()
  if (command) {
    settings.sessionCommand = { ...settings.sessionCommand, command }
    persistence.save()
  }
  return settings.sessionCommand.command
}
