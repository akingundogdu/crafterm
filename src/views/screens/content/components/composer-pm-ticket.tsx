import { Component } from '@geajs/core'
import './composer-pm-ticket.css'
import store, { PM_KEY_PLACEHOLDER } from './composer-pm-ticket.store'

// The PianoPal PM controls under the title and branch inputs: the "Create ticket" toggle
// (also "/crafterm-ticket-create" and "/create-pm-ticket") and the "PM ticket key" input (shown by
// "/pm-ticket"). A key wins over the toggle, which then reads as ignored. The input is
// uncontrolled; its text goes to the composer store's draft on every keystroke.
export default class ComposerPmTicket extends Component {
  template() {
    const isCreateOn = store.isCreateOn
    const isIgnored = store.isCreateIgnored
    const isKeyMode = store.isKeyMode
    return (
      <div class="composer-pm-ticket">
        <button
          class={'composer-pm-ticket-toggle' + (isCreateOn ? ' active' : '') + (isIgnored ? ' is-ignored' : '')}
          title={store.createTitle}
          aria-pressed={isCreateOn ? 'true' : 'false'}
          onClick={() => store.toggleCreate()}
        >
          {store.createText}
        </button>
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
