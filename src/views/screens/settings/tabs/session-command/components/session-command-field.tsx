import { Component } from '@geajs/core'
import './session-command-field.css'

export interface SessionCommandFieldProps {
  label: string
  value: string
  onCommit: (raw: string) => string
}

// One labelled text input of the session command. The input is uncontrolled and seeded in
// onAfterRender; on change it commits and shows back the value the store kept.
export default class SessionCommandField extends Component {
  declare props: SessionCommandFieldProps
  input: HTMLInputElement | null = null

  // Keystrokes inside the field must not reach the app's global keybindings.
  private stop = (e: KeyboardEvent): void => {
    e.stopPropagation()
  }

  private commit = (): void => {
    if (this.input) this.input.value = this.props.onCommit(this.input.value)
  }

  onAfterRender(): void {
    if (this.input) this.input.value = this.props.value
  }

  template() {
    return (
      <label class="session-command-field">
        <span class="session-command-field-label">{this.props.label}</span>
        <input
          type="text"
          class="session-command-field-input"
          ref={this.input}
          onKeyDown={this.stop}
          onChange={this.commit}
        />
      </label>
    )
  }
}
