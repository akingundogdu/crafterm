import { Component } from '@geajs/core'
import { UITexts } from '@texts'
import './lazy-load-settings.css'
import LazyLoadRow from './components/lazy-load-row'
import store, { setLazyLoadEnabled, setLazyLoadEntry } from './lazy-load-settings.store'

// Reactive part of the "Terminal loading" block: the on/off checkbox and one row per
// startup entry. It reads the store in its template, so the rows re-render when the rule
// is switched on or off.
class LazyLoadSettingsList extends Component {
  private enabledInput: HTMLInputElement | null = null

  onAfterRender(): void {
    if (this.enabledInput) this.enabledInput.checked = store.enabled
  }

  template() {
    const enabled = store.enabled
    const rows = store.rows
    const copy = UITexts.Settings.sidebar.lazyLoad
    return (
      <div class="lazy-load-settings-list">
        <label class="lazy-load-settings-enable">
          <input
            type="checkbox"
            ref={this.enabledInput}
            onChange={() => setLazyLoadEnabled(this.enabledInput?.checked ?? false)}
          />
          <span>{copy.enabled}</span>
        </label>
        <div class="lazy-load-settings-always">{copy.alwaysLoad}</div>
        {rows.map((r) => (
          <LazyLoadRow
            key={r.id}
            label={r.label}
            color={r.color}
            checked={r.checked}
            disabled={!enabled}
            onToggle={(included: boolean) => setLazyLoadEntry(r.id, included)}
          />
        ))}
      </div>
    )
  }
}

// The "Terminal loading" block of Settings -> Sidebar. Thin shell: the heading is static,
// the rows are the reactive LazyLoadSettingsList child.
class LazyLoadSettingsEditor extends Component {
  template() {
    return (
      <div class="lazy-load-settings">
        <div class="settings-subhead">{UITexts.Settings.sidebar.lazyLoad.heading}</div>
        <LazyLoadSettingsList />
      </div>
    )
  }
}

// Mounts the block into its container, seeding the store from settings first.
export function buildLazyLoadSettings(host: HTMLElement): void {
  store.reload()
  new LazyLoadSettingsEditor().render(host)
}
