import { Component } from '@geajs/core'
import './composer-model.css'
import store, { MODEL_TITLE, EFFORT_TITLE, ULTRATHINK_LABEL, ULTRATHINK_TITLE } from './composer-model.store'

// The model and effort pickers and the Ultrathink toggle, at the right end of the
// composer's toolbar. The picks become whole-session Claude flags (--model, --effort);
// the toggle prefixes the prompt. The effort list follows the chosen model.
export default class ComposerModel extends Component {
  template() {
    const model = store.model ?? ''
    const effort = store.effort ?? ''
    const isUltrathink = store.isUltrathink
    return (
      <div class="composer-model">
        <select
          class="composer-model-select"
          title={MODEL_TITLE}
          onChange={(e: Event) => store.pickModel((e.target as HTMLSelectElement).value)}
        >
          {store.modelOptions.map((o) => (
            <option key={o.value} value={o.value} selected={o.value === model}>
              {o.label}
            </option>
          ))}
        </select>
        <select
          class="composer-model-select"
          title={EFFORT_TITLE}
          onChange={(e: Event) => store.pickEffort((e.target as HTMLSelectElement).value)}
        >
          {store.effortOptions.map((o) => (
            <option key={o.value} value={o.value} selected={o.value === effort}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          class={'composer-model-ultrathink' + (isUltrathink ? ' active' : '')}
          title={ULTRATHINK_TITLE}
          onClick={() => store.toggleUltrathink()}
        >
          {ULTRATHINK_LABEL}
        </button>
      </div>
    )
  }
}
