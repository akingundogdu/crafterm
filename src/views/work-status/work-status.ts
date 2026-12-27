import type { TabWorkStatus, WorkStatus, WorkStatusAction } from '@views/types/types'
import type { ContextMenuItem } from '@views/components/context-menu/context-menu.types'

// User-defined work statuses: the built-in defaults, validation of the saved list,
// and the generated CSS that colours rows, pills and section dots. Pure over its
// inputs (no settings import), so state.ts can use the defaults without a cycle.

// The built-in ids 'progress', 'review' and 'test' are stored on saved tabs and
// produced by the ticket mapping, so they must never change.
export const DEFAULT_WORK_STATUSES: WorkStatus[] = [
  { id: 'progress', title: 'In progress', color: '#f59e0b' },
  { id: 'review', title: 'Review', color: '#f2643a' },
  { id: 'test', title: 'Testing', color: '#22c55e' },
  { id: 'now', title: 'Working on now', color: '#3b82f6' },
  { id: 'later', title: 'Do it later', color: '#a78bfa' },
  { id: 'manual-test', title: 'Needs manual test', color: '#ec4899' }
]

export const WORK_STATUS_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/
export const WORK_STATUS_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/
export const WORK_STATUS_TITLE_MAX = 60

export const WORK_STATUS_ACTIONS: readonly WorkStatusAction[] = ['unload', 'load', 'close']

export function isWorkStatusAction(v: unknown): v is WorkStatusAction {
  return typeof v === 'string' && (WORK_STATUS_ACTIONS as readonly string[]).includes(v)
}

// Validates a saved work-status list. Returns null when the value is not an array
// (the caller then keeps the defaults); otherwise returns the valid rows, in saved
// order, dropping malformed rows and duplicate ids. An empty array is valid: the
// user may delete every status.
export function parseWorkStatuses(raw: unknown): WorkStatus[] | null {
  if (!Array.isArray(raw)) return null
  const out: WorkStatus[] = []
  const seen = new Set<string>()
  for (const row of raw) {
    const r: Record<string, unknown> = typeof row === 'object' && row !== null ? (row as Record<string, unknown>) : {}
    const id = typeof r.id === 'string' ? r.id : ''
    const title = typeof r.title === 'string' ? r.title.trim() : ''
    const color = typeof r.color === 'string' ? r.color : ''
    if (!WORK_STATUS_ID_PATTERN.test(id) || seen.has(id)) continue
    if (!title || !WORK_STATUS_COLOR_PATTERN.test(color)) continue
    seen.add(id)
    const status: WorkStatus = { id, title: title.slice(0, WORK_STATUS_TITLE_MAX), color }
    // An unknown action drops only the field; the status itself is kept.
    if (isWorkStatusAction(r.action)) status.action = r.action
    out.push(status)
  }
  return out
}

// The statuses in effect: the configured list, or the built-in defaults when no
// list is configured.
export function resolveWorkStatuses(list: WorkStatus[] | undefined): WorkStatus[] {
  return list ?? DEFAULT_WORK_STATUSES
}

export function findWorkStatus(statuses: WorkStatus[], id: string): WorkStatus | undefined {
  return statuses.find((s) => s.id === id)
}

// How a status for finished work may be called, as foldTitle writes it.
const DONE_TITLES = ['done', 'bitti', 'tamamlandi']

const foldTitle = (title: string): string =>
  title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\p{M}/gu, '').replace(/ı/g, 'i').trim()

// The status for finished work. None is built in, so it is known by its title.
export function findDoneStatus(statuses: WorkStatus[]): WorkStatus | undefined {
  return statuses.find((s) => DONE_TITLES.includes(foldTitle(s.title)))
}

// The action a status runs when a terminal is moved to it by hand, or null.
export function workStatusActionFor(statuses: WorkStatus[], id: string): WorkStatusAction | null {
  return findWorkStatus(statuses, id)?.action ?? null
}

// Children of the "Change status" submenu (sidebar and pane menus): one row per
// configured status, the current one ticked, then "Clear status" while the tab has a
// hand-set status (current !== undefined).
export function changeStatusChildren(
  statuses: WorkStatus[],
  current: TabWorkStatus | undefined,
  onPick: (id: string) => void,
  onClear: () => void
): ContextMenuItem[] {
  const children: ContextMenuItem[] = statuses.map((s) => ({
    label: (s.id === current ? '✓ ' : '') + s.title,
    run: () => onPick(s.id)
  }))
  if (current !== undefined) children.push({ label: 'Clear status', run: onClear })
  return children
}

// Flip one id in the collapsed-sections list (returns a new array).
export function toggleCollapsedId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
}

// CSS for every status, keyed by its id and coloured by its configured colour. The
// classes are the row tint (`crtree-work-status-<id>`), the sidebar pill
// (`crtree-status-work-status-<id>`) and the legacy pill (`claude-work-status-<id>`).
// Ids and colours are validated first, so nothing unsafe reaches the stylesheet.
export function workStatusCss(statuses: WorkStatus[]): string {
  return statuses
    .filter((s) => WORK_STATUS_ID_PATTERN.test(s.id) && WORK_STATUS_COLOR_PATTERN.test(s.color))
    .map((s) => {
      const c = s.color
      const row = 'crtree-work-status-' + s.id
      const pill = 'crtree-status-work-status-' + s.id
      return [
        `.${row}:not(.crtree-active) { background: color-mix(in srgb, ${c} 20%, transparent); border-color: color-mix(in srgb, ${c} 45%, transparent); }`,
        `.${row}:not(.crtree-active):hover { background: color-mix(in srgb, ${c} 28%, transparent); }`,
        `.${row}.crtree-active { box-shadow: inset 4px 0 0 0 ${c}; }`,
        `.${pill} { color: ${c}; background: color-mix(in srgb, ${c} 16%, transparent); }`,
        `.crtree-selected:not(.crtree-active) .${pill} { color: var(--sidebar-selected-text, ${c}); }`,
        `.claude-status.claude-work-status-${s.id} { color: ${c}; background: color-mix(in srgb, ${c} 16%, transparent); }`
      ].join('\n')
    })
    .join('\n')
}

// Writes the generated CSS into the shell's <style id="work-status-style"> (declared
// in index.html, after the app stylesheets so its equal-specificity rules win).
export function applyWorkStatusStyles(statuses: WorkStatus[]): void {
  const style = document.getElementById('work-status-style')
  if (style) style.textContent = workStatusCss(statuses)
}
