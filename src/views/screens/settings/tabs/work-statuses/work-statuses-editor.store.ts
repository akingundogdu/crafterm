import { Store } from '@geajs/core'
import type { WorkStatus, WorkStatusAction } from '@views/types/types'
import { settings, requestSidebar } from '@views/state/spine'
import { uid } from '@views/state/state'
import { persistence } from '@repositories/persistence.service'
import {
  WORK_STATUS_COLOR_PATTERN,
  WORK_STATUS_TITLE_MAX,
  applyWorkStatusStyles,
  isWorkStatusAction
} from '@views/work-status/work-status'

// Choices of the per-status action select. '' means no action (the field is removed).
export const WORK_STATUS_ACTION_OPTIONS: { value: '' | WorkStatusAction; label: string }[] = [
  { value: '', label: 'No action' },
  { value: 'unload', label: 'Unload terminal' },
  { value: 'load', label: 'Open terminal' },
  { value: 'close', label: 'Close terminal' }
]

// Reactive mirror of settings.workStatuses for the editor list. Structural changes
// (add, move, delete) and title/colour edits all reload the mirror, so the list the
// view reads is always the saved order.
class WorkStatusesEditorStore extends Store {
  statuses: WorkStatus[] = []

  reload(): void {
    this.statuses = settings.workStatuses.map((s) => ({ ...s }))
  }
}

const store = new WorkStatusesEditorStore()
export default store

// Every edit goes through here: live CSS for the status colours, a sidebar re-render,
// the save, and a fresh mirror for the editor.
function commit(): void {
  applyWorkStatusStyles(settings.workStatuses)
  requestSidebar()
  persistence.save()
  store.reload()
}

// A new status with a placeholder title and a neutral colour; the user edits both.
export function addWorkStatus(): void {
  settings.workStatuses.push({ id: uid('ws'), title: 'New status', color: '#8b8b98' })
  commit()
}

// Moves the status at `index` one place up (delta -1) or down (delta +1).
export function moveWorkStatus(index: number, delta: -1 | 1): void {
  const to = index + delta
  if (to < 0 || to >= settings.workStatuses.length) return
  const [moved] = settings.workStatuses.splice(index, 1)
  settings.workStatuses.splice(to, 0, moved)
  commit()
}

// Removes a status. Tabs that used it keep their saved id and simply show no status.
export function deleteWorkStatus(id: string): void {
  settings.workStatuses = settings.workStatuses.filter((s) => s.id !== id)
  commit()
}

// Commits a trimmed title. A blank title keeps the previous one. Returns the title in
// effect so the input can show it.
export function setWorkStatusTitle(id: string, raw: string): string {
  const status = settings.workStatuses.find((s) => s.id === id)
  if (!status) return ''
  const title = raw.trim().slice(0, WORK_STATUS_TITLE_MAX)
  if (title && title !== status.title) {
    status.title = title
    commit()
  }
  return status.title
}

// Commits the action a terminal runs when moved to this status by hand. '' removes it.
export function setWorkStatusAction(id: string, raw: string): void {
  const status = settings.workStatuses.find((s) => s.id === id)
  if (!status) return
  if (raw === '') {
    if (status.action === undefined) return
    delete status.action
    commit()
    return
  }
  if (!isWorkStatusAction(raw) || status.action === raw) return
  status.action = raw
  commit()
}

// Commits a #rrggbb colour from the colour picker.
export function setWorkStatusColor(id: string, color: string): void {
  const status = settings.workStatuses.find((s) => s.id === id)
  if (!status || !WORK_STATUS_COLOR_PATTERN.test(color) || status.color === color) return
  status.color = color
  commit()
}
