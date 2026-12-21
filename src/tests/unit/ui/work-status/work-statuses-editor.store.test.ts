// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { WorkStatus } from '@views/types/types'

const h = vi.hoisted(() => ({
  settings: { workStatuses: [] as WorkStatus[] },
  save: vi.fn(),
  requestSidebar: vi.fn()
}))

vi.mock('@views/state/spine', () => ({ settings: h.settings, requestSidebar: () => h.requestSidebar() }))
vi.mock('@views/state/state', () => ({ uid: (p: string) => p + '-1' }))
vi.mock('@repositories/persistence.service', () => ({ persistence: { save: () => h.save() } }))

const { setWorkStatusAction, WORK_STATUS_ACTION_OPTIONS } = await import(
  '@views/screens/settings/tabs/work-statuses/work-statuses-editor.store'
)
const { buildWorkStatusesEditor } = await import(
  '@views/screens/settings/tabs/work-statuses/work-statuses-editor'
)

const BASE: WorkStatus[] = [
  { id: 'a', title: 'A', color: '#112233', action: 'unload' },
  { id: 'b', title: 'B', color: '#445566' }
]

beforeEach(() => {
  vi.clearAllMocks()
  h.settings.workStatuses = BASE.map((s) => ({ ...s }))
})

describe('setWorkStatusAction', () => {
  it('sets a valid action', () => {
    setWorkStatusAction('b', 'close')
    expect(h.settings.workStatuses[1].action).toBe('close')
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('removes the field for the empty choice', () => {
    setWorkStatusAction('a', '')
    expect('action' in h.settings.workStatuses[0]).toBe(false)
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('ignores an invalid value', () => {
    setWorkStatusAction('a', 'explode')
    expect(h.settings.workStatuses[0].action).toBe('unload')
    expect(h.save).not.toHaveBeenCalled()
  })

  it('skips a write when the value is unchanged, and an unknown id', () => {
    setWorkStatusAction('a', 'unload')
    setWorkStatusAction('b', '')
    setWorkStatusAction('gone', 'close')
    expect(h.save).not.toHaveBeenCalled()
  })
})

describe('work status action select (rendered)', () => {
  async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 0))
  }

  it('offers the four choices and seeds each saved value', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    buildWorkStatusesEditor(host)
    await waitFor(() => host.querySelectorAll('select.work-status-row-action').length === 2)
    const selects = host.querySelectorAll<HTMLSelectElement>('select.work-status-row-action')
    expect(selects.length).toBe(2)
    expect(Array.from(selects[0].options).map((o) => o.value)).toEqual(['', 'unload', 'load', 'close'])
    expect(Array.from(WORK_STATUS_ACTION_OPTIONS.map((o) => o.label))).toEqual([
      'No action',
      'Unload terminal',
      'Open terminal',
      'Close terminal'
    ])
    expect(selects[0].value).toBe('unload')
    expect(selects[1].value).toBe('')
    host.remove()
  })

  it('commits a changed choice to the saved status', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    buildWorkStatusesEditor(host)
    await waitFor(() => host.querySelectorAll('select.work-status-row-action').length === 2)
    const select = host.querySelectorAll<HTMLSelectElement>('select.work-status-row-action')[1]
    select.value = 'load'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    expect(h.settings.workStatuses[1].action).toBe('load')
    // The commit re-renders the list; the row must still show the saved choice.
    await new Promise((r) => setTimeout(r, 20))
    const after = host.querySelectorAll<HTMLSelectElement>('select.work-status-row-action')[1]
    expect(after.value).toBe('load')

    // Back to "No action" clears the saved field and the row shows it.
    after.value = ''
    after.dispatchEvent(new Event('change', { bubbles: true }))
    expect('action' in h.settings.workStatuses[1]).toBe(false)
    await new Promise((r) => setTimeout(r, 20))
    expect(host.querySelectorAll<HTMLSelectElement>('select.work-status-row-action')[1].value).toBe('')
    host.remove()
  })
})
