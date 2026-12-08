import { Store } from '@geajs/core'
import { UITexts } from '@texts'
import { settings } from '@views/state/spine'
import { persistence } from '@repositories/persistence.service'
import { LAZY_LOAD_NO_STATUS, LAZY_LOAD_PINNED } from '@views/lazy-load/lazy-load'

export interface LazyLoadRowData {
  id: string
  label: string
  color: string | null
  checked: boolean
}

// Reactive mirror of settings.lazyLoad for the settings rows: whether the rule is on
// (the rows are disabled while it is off) and one row per entry of loadAtStartup. The
// checkboxes keep their own state; the mirror is rebuilt when the panel is mounted.
class LazyLoadSettingsStore extends Store {
  enabled = true
  rows: LazyLoadRowData[] = []

  reload(): void {
    const included = settings.lazyLoad.loadAtStartup
    const copy = UITexts.Settings.sidebar.lazyLoad
    this.enabled = settings.lazyLoad.enabled
    this.rows = [
      { id: LAZY_LOAD_PINNED, label: copy.pinned, color: null, checked: included.includes(LAZY_LOAD_PINNED) },
      ...settings.workStatuses.map((s) => ({
        id: s.id,
        label: s.title,
        color: s.color,
        checked: included.includes(s.id)
      })),
      { id: LAZY_LOAD_NO_STATUS, label: copy.noStatus, color: null, checked: included.includes(LAZY_LOAD_NO_STATUS) }
    ]
  }
}

const store = new LazyLoadSettingsStore()
export default store

// Turns the rule on or off. Off keeps the list, and every terminal loads at startup.
export function setLazyLoadEnabled(enabled: boolean): void {
  settings.lazyLoad.enabled = enabled
  store.reload()
  persistence.save()
}

// Includes or leaves out one entry of loadAtStartup (a work-status id, 'pinned' or 'none').
export function setLazyLoadEntry(id: string, included: boolean): void {
  const rest = settings.lazyLoad.loadAtStartup.filter((x) => x !== id)
  settings.lazyLoad.loadAtStartup = included ? [...rest, id] : rest
  persistence.save()
}
