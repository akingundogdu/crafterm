import { Component } from '@geajs/core'
import './work-status-row.css'
import type { WorkStatusRowProps } from './work-status-row.types'
import { WORK_STATUS_ACTION_OPTIONS } from '../work-statuses-editor.store'

// One configured work status: title input, colour picker, move up/down, delete. The
// inputs are uncontrolled and seeded in onAfterRender (a `value=` binding would make gea
// treat them as controlled). The parent keys each row by status id, so a move keeps the
// same input elements.
export default class WorkStatusRow extends Component {
  declare props: WorkStatusRowProps
  titleInput: HTMLInputElement | null = null
  colorInput: HTMLInputElement | null = null
  actionSelect: HTMLSelectElement | null = null

  // Keystrokes inside the fields must not reach the app's global keybindings.
  private stop = (e: KeyboardEvent): void => {
    e.stopPropagation()
  }

  private commitTitle = (): void => {
    if (!this.titleInput) return
    this.titleInput.value = this.props.onTitle(this.titleInput.value)
  }

  private commitColor = (): void => {
    if (this.colorInput) this.props.onColor(this.colorInput.value)
  }

  private commitAction = (): void => {
    if (this.actionSelect) this.props.onAction(this.actionSelect.value)
  }

  onAfterRender(): void {
    if (this.titleInput) this.titleInput.value = this.props.title
    if (this.colorInput) this.colorInput.value = this.props.color
    if (this.actionSelect) this.actionSelect.value = this.props.action ?? ''
  }

  template() {
    return (
      <div class="work-status-row">
        <input
          type="color"
          class="work-status-row-color"
          title="Status colour"
          ref={this.colorInput}
          onChange={this.commitColor}
        />
        <input
          type="text"
          class="work-status-row-title"
          maxLength={60}
          placeholder="Status title"
          ref={this.titleInput}
          onKeyDown={this.stop}
          onChange={this.commitTitle}
        />
        <select
          class="work-status-row-action"
          title="Action when a terminal is moved to this status"
          ref={this.actionSelect}
          onKeyDown={this.stop}
          onChange={this.commitAction}
        >
          {WORK_STATUS_ACTION_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button class="work-status-row-button" type="button" title="Move up" onClick={() => this.props.onMove(-1)}>
          ↑
        </button>
        <button class="work-status-row-button" type="button" title="Move down" onClick={() => this.props.onMove(1)}>
          ↓
        </button>
        <button class="work-status-row-button" type="button" title="Delete status" onClick={() => this.props.onDelete()}>
          ×
        </button>
      </div>
    )
  }
}
