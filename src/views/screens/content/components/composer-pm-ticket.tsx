import { Component } from '@geajs/core'
import './composer-pm-ticket.css'
import store, { PM_KEY_PLACEHOLDER } from './composer-pm-ticket.store'

// The PianoPal PM controls under the title and branch inputs: the "Create PM ticket"
// chip (toggled with "/create-pm-ticket") and the "PM ticket key" input (shown by
// "/pm-ticket"). A key wins over the create chip, which then reads as ignored. The
// input is uncontrolled; its text goes to the composer store's draft on every keystroke.
export default class ComposerPmTicket extends Component {
  template() {
    const isCreateOn = store.isCreateOn
    const isKeyMode = store.isKeyMode
    const isKeySet = store.isKeySet
    return (
      <div class="composer-pm-ticket">
        {isCreateOn ? (
          <span class={'composer-pm-ticket-chip' + (isKeySet ? ' is-ignored' : '')} title={store.chipTitle}>
            {store.chipText}
            <button class="composer-pm-ticket-clear" title="Remove" onClick={() => store.removeCreate()}>
              ×
            </button>
          </span>
        ) : null}
        {isKeyMode ? (
          <input
            type="text"
            class="composer-pm-ticket-key"
            placeholder={PM_KEY_PLACEHOLDER}
            onInput={(e: Event) => store.setKey((e.target as HTMLInputElement).value)}
            onKeyDown={(e: KeyboardEvent) => e.stopPropagation()}
          />
        ) : null}
      </div>
    )
  }
}
