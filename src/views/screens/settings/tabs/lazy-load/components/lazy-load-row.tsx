import { Component } from '@geajs/core'
import './lazy-load-row.css'

export interface LazyLoadRowProps {
  label: string
  color: string | null
  checked: boolean
  disabled: boolean
  onToggle: (included: boolean) => void
}

// One entry of "Always load at startup": a checkbox, the status colour dot (when it is a
// work status) and the label. The checkbox is uncontrolled and seeded in onAfterRender.
export default class LazyLoadRow extends Component {
  declare props: LazyLoadRowProps
  input: HTMLInputElement | null = null

  onAfterRender(): void {
    if (this.input) this.input.checked = this.props.checked
  }

  template() {
    return (
      <label class="lazy-load-row">
        <input
          type="checkbox"
          ref={this.input}
          disabled={this.props.disabled}
          onChange={() => this.props.onToggle(this.input?.checked ?? false)}
        />
        {this.props.color ? <span class="lazy-load-row-dot" style={{ background: this.props.color }} /> : null}
        <span class="lazy-load-row-label">{this.props.label}</span>
      </label>
    )
  }
}
