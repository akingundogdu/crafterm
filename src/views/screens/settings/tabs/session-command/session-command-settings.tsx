import { Component } from '@geajs/core'
import { UITexts } from '@texts'
import './session-command-settings.css'
import SessionCommandField from './components/session-command-field'
import {
  sessionCommandValues,
  setSessionCommandCommand,
  setSessionCommandTitle
} from './session-command-settings.store'

// The "Session command" block of Settings -> Sidebar: the menu title and the command sent to
// every idle Claude session from the sidebar ⋯ menu.
class SessionCommandSettingsEditor extends Component {
  template() {
    const copy = UITexts.Settings.sidebar.sessionCommand
    const values = sessionCommandValues()
    return (
      <div class="session-command-settings">
        <div class="settings-subhead">{copy.heading}</div>
        <SessionCommandField label={copy.title} value={values.title} onCommit={setSessionCommandTitle} />
        <SessionCommandField label={copy.command} value={values.command} onCommit={setSessionCommandCommand} />
      </div>
    )
  }
}

// Mounts the block into its container, reading the saved values at mount.
export function buildSessionCommandSettings(host: HTMLElement): void {
  new SessionCommandSettingsEditor().render(host)
}
