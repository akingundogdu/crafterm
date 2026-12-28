import { Component } from '@geajs/core'
import { UITexts } from '@texts'
import './slack-settings.css'
import store, {
  loadLinkStarts,
  loadSlackSettings,
  removeSlackToken,
  saveSlackSettings,
  setJobStarts,
  setLinkStarts,
  setPermissionAnswers,
  testSlackSettings
} from './slack-settings.store'

// Settings -> Slack: the bot token (write-only: it shows only whether one is set), the
// channel, the owner's member ID, and a connection test. The inputs are uncontrolled.
class SlackSettingsPanel extends Component {
  tokenInput: HTMLInputElement | null = null
  channelInput: HTMLInputElement | null = null
  ownerInput: HTMLInputElement | null = null

  permissionsInput: HTMLInputElement | null = null
  jobsInput: HTMLInputElement | null = null
  linksInput: HTMLInputElement | null = null

  // The boxes show what is stored, not what was clicked.
  private syncSwitches(): void {
    if (this.permissionsInput) this.permissionsInput.checked = store.isAnsweringPermissions
    if (this.jobsInput) this.jobsInput.checked = store.isStartingJobs
    if (this.linksInput) this.linksInput.checked = store.isAllowingLinks
  }

  private togglePermissions = async (): Promise<void> => {
    await setPermissionAnswers(this.permissionsInput?.checked ?? false)
    this.syncSwitches()
  }

  private toggleJobs = async (): Promise<void> => {
    await setJobStarts(this.jobsInput?.checked ?? false)
    this.syncSwitches()
  }

  private toggleLinks = async (): Promise<void> => {
    await setLinkStarts(this.linksInput?.checked ?? false)
    this.syncSwitches()
  }

  private removeToken = async (): Promise<void> => {
    await removeSlackToken()
    this.syncSwitches()
  }

  // Keystrokes inside a field must not reach the app's global keybindings.
  private stop = (e: KeyboardEvent): void => {
    e.stopPropagation()
  }

  async load(): Promise<void> {
    const { channelId, ownerId } = await loadSlackSettings()
    if (this.channelInput) this.channelInput.value = channelId
    if (this.ownerInput) this.ownerInput.value = ownerId
    await loadLinkStarts()
    this.syncSwitches()
  }

  private save = async (): Promise<boolean> => {
    const config = { channelId: this.channelInput?.value ?? '', ownerId: this.ownerInput?.value ?? '' }
    const isSaved = await saveSlackSettings(config, this.tokenInput?.value.trim() ?? '')
    if (isSaved && this.tokenInput) this.tokenInput.value = ''
    return isSaved
  }

  // What is tested is what is stored, so the fields are saved first.
  private test = async (): Promise<void> => {
    if (await this.save()) await testSlackSettings()
  }

  template() {
    const copy = UITexts.Slack.settings
    return (
      <div class="slack-settings">
        <div class="settings-subhead">{copy.heading}</div>
        <div class="slack-settings-hint">{copy.description}</div>
        <label class="slack-settings-field">
          <span class="slack-settings-label">{copy.token}</span>
          <input
            type="password"
            class="slack-settings-token"
            autocomplete="off"
            placeholder="xoxb-…"
            ref={this.tokenInput}
            onKeyDown={this.stop}
          />
          <span class="slack-settings-hint slack-settings-token-state">
            {store.hasToken ? copy.tokenSet : copy.tokenNotSet}
          </span>
        </label>
        <label class="slack-settings-field">
          <span class="slack-settings-label">{copy.channelId}</span>
          <input type="text" class="slack-settings-channel" ref={this.channelInput} onKeyDown={this.stop} />
        </label>
        <label class="slack-settings-field">
          <span class="slack-settings-label">{copy.ownerId}</span>
          <input type="text" class="slack-settings-owner" ref={this.ownerInput} onKeyDown={this.stop} />
          <span class="slack-settings-hint">{copy.ownerHint}</span>
        </label>
        <div class="slack-settings-field">
          <label class="slack-settings-permissions">
            <input
              type="checkbox"
              class="slack-settings-permissions-input"
              ref={this.permissionsInput}
              disabled={store.busy || (!store.hasToken && !store.isAnsweringPermissions)}
              onChange={() => void this.togglePermissions()}
            />
            <span>{copy.permissions}</span>
          </label>
          <span class="slack-settings-hint slack-settings-permissions-warning">{copy.permissionsWarning}</span>
          <span class="slack-settings-hint">{copy.permissionsHint}</span>
        </div>
        <div class="slack-settings-field">
          <label class="slack-settings-jobs">
            <input
              type="checkbox"
              class="slack-settings-jobs-input"
              ref={this.jobsInput}
              disabled={store.busy || (!store.hasToken && !store.isStartingJobs)}
              onChange={() => void this.toggleJobs()}
            />
            <span>{copy.jobs}</span>
          </label>
          <span class="slack-settings-hint slack-settings-jobs-warning">{copy.jobsWarning}</span>
        </div>
        <div class="slack-settings-field">
          <label class="slack-settings-links">
            <input
              type="checkbox"
              class="slack-settings-links-input"
              aria-describedby="slack-settings-links-warning"
              ref={this.linksInput}
              disabled={store.busy}
              onChange={() => void this.toggleLinks()}
            />
            <span>{UITexts.WorkLink.settings.label}</span>
          </label>
          <span id="slack-settings-links-warning" class="slack-settings-hint slack-settings-links-warning">{UITexts.WorkLink.settings.warning}</span>
        </div>
        <div class="slack-settings-actions">
          <button class="slack-settings-button slack-settings-save" disabled={store.busy} onClick={() => void this.save()}>
            {copy.save}
          </button>
          <button class="slack-settings-button slack-settings-test" disabled={store.busy} onClick={() => void this.test()}>
            {copy.test}
          </button>
          <button
            class="slack-settings-button slack-settings-remove"
            disabled={store.busy || !store.hasToken}
            onClick={() => void this.removeToken()}
          >
            {copy.remove}
          </button>
        </div>
        <div class={store.isError ? 'slack-settings-message slack-settings-error' : 'slack-settings-message'}>
          {store.message}
        </div>
      </div>
    )
  }
}

// Mounts the panel into its container and loads the saved settings.
export function buildSlackSettings(host: HTMLElement): void {
  const panel = new SlackSettingsPanel()
  panel.render(host)
  void panel.load()
}
