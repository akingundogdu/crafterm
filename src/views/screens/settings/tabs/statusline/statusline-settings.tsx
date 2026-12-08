import { Component } from '@geajs/core'
import { UITexts } from '@texts'
import './statusline-settings.css'
import store, { loadStatusline, toggleStatusline } from './statusline-settings.store'

// The "Claude statusline integration" block of Settings -> Sidebar: what the bridge does,
// whether it is installed, the previous statusline command it wraps, and one button.
class StatuslineSettingsPanel extends Component {
  template() {
    const copy = UITexts.Settings.sidebar.statusline
    const installed = store.installed
    const previous = store.previousCommand
    return (
      <div class="statusline-settings">
        <div class="settings-subhead">{copy.heading}</div>
        <div class="statusline-settings-description">{copy.description}</div>
        <div class="statusline-settings-state">{installed ? copy.installed : copy.notInstalled}</div>
        {previous ? (
          <div class="statusline-settings-previous">
            {copy.previousCommand}: <code>{previous}</code>
          </div>
        ) : null}
        <div class="statusline-settings-actions">
          <button class="statusline-settings-button" disabled={store.busy} onClick={() => void toggleStatusline()}>
            {installed ? copy.uninstall : copy.install}
          </button>
        </div>
        {store.error ? <div class="statusline-settings-error">{store.error}</div> : null}
      </div>
    )
  }
}

// Mounts the block into its container and loads the current state.
export function buildStatuslineSettings(host: HTMLElement): void {
  new StatuslineSettingsPanel().render(host)
  void loadStatusline()
}
