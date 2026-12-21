import { Component } from '@geajs/core'
import './composer-status.css'
import store from './composer-status.store'

// The work status chip in the composer's context row, beside the Labels dropdown: the
// status picked with "/<status>", shown with its colour dot. The × clears it. Renders
// nothing while no (configured) status is set.
export default class ComposerStatus extends Component {
  template() {
    const status = store.status
    return (
      <span class="composer-status">
        {status ? (
          <span class="composer-status-chip" title={'Work status: ' + status.title}>
            <span class="composer-status-dot" style={{ backgroundColor: status.color }} />
            <span class="composer-status-text">{status.title}</span>
            <button class="composer-status-clear" title="Clear status" onClick={() => store.clear()}>
              ×
            </button>
          </span>
        ) : null}
      </span>
    )
  }
}
