import { Component } from '@geajs/core'
import './work-statuses-editor.css'
import WorkStatusRow from './components/work-status-row'
import store, {
  addWorkStatus,
  moveWorkStatus,
  deleteWorkStatus,
  setWorkStatusTitle,
  setWorkStatusColor,
  setWorkStatusAction
} from './work-statuses-editor.store'

// Reactive list of the configured work statuses plus "+ Add status". It reads
// store.statuses in the template, so gea re-renders it after every add, move, delete
// and edit (the reminders pattern; a bare rev counter is not tracked). Rows are keyed by
// status id.
class WorkStatusesList extends Component {
  template() {
    const statuses = store.statuses
    const last = statuses.length - 1
    return (
      <div class="work-statuses-list">
        {statuses.map((s, idx) => (
          <WorkStatusRow
            key={s.id}
            id={s.id}
            title={s.title}
            color={s.color}
            action={s.action}
            onTitle={(raw: string) => setWorkStatusTitle(s.id, raw)}
            onColor={(color: string) => setWorkStatusColor(s.id, color)}
            onAction={(raw: string) => setWorkStatusAction(s.id, raw)}
            onMove={(delta: -1 | 1) => moveWorkStatus(idx, delta)}
            onDelete={() => deleteWorkStatus(s.id)}
          />
        ))}
        <button class="settings-inline-btn" onClick={() => addWorkStatus()}>
          + Add status
        </button>
      </div>
    )
  }
}

// The "Work statuses" block of Settings -> Sidebar. Thin shell: the heading and hint
// are static, the list is the reactive WorkStatusesList child.
class WorkStatusesEditor extends Component {
  template() {
    return (
      <div class="work-statuses-editor">
        <div class="settings-subhead">Work statuses</div>
        <p class="work-statuses-hint">
          Tabs with a status are grouped in a section at the top of the sidebar, in this order. A status can be set by
          hand from a tab's menu or come from its ticket. An action runs when you move a terminal to the status by hand.
        </p>
        <WorkStatusesList />
      </div>
    )
  }
}

// Mounts the editor into its container, seeding the mirror from settings first.
export function buildWorkStatusesEditor(host: HTMLElement): void {
  store.reload()
  new WorkStatusesEditor().render(host)
}
