// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'

const settings = vi.hoisted(() => ({
  lazyLoad: { enabled: true, loadAtStartup: ['review'] } as { enabled: boolean; loadAtStartup: string[] },
  workStatuses: [{ id: 'review', title: 'Review', color: '#f2643a' }]
}))
const save = vi.hoisted(() => vi.fn())

vi.mock('@views/state/spine', () => ({ settings }))
vi.mock('@repositories/persistence.service', () => ({ persistence: { save } }))

const { buildLazyLoadSettings } = await import('@views/screens/settings/tabs/lazy-load/lazy-load-settings')

// gea renders asynchronously: wait until the rows are in the DOM.
async function mount(): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  buildLazyLoadSettings(host)
  await vi.waitFor(() => expect(host.querySelectorAll('.lazy-load-row').length).toBe(3))
  return host
}

function rowInputs(host: HTMLElement): HTMLInputElement[] {
  return [...host.querySelectorAll<HTMLInputElement>('.lazy-load-row input')]
}

function toggle(input: HTMLInputElement, checked: boolean): void {
  input.checked = checked
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

beforeEach(() => {
  document.body.innerHTML = ''
  save.mockClear()
  settings.lazyLoad = { enabled: true, loadAtStartup: ['review'] }
})

describe('lazy-load settings — mount', () => {
  it('lists pinned, each work status and no-status, seeded from the saved rule', async () => {
    const host = await mount()
    const labels = [...host.querySelectorAll('.lazy-load-row-label')].map((e) => e.textContent)
    expect(labels).toEqual(['Pinned', 'Review', 'No status'])
    const [pinned, review, none] = rowInputs(host)
    expect(pinned.checked).toBe(false)
    expect(review.checked).toBe(true)
    expect(none.checked).toBe(false)
    expect(rowInputs(host).every((i) => !i.disabled)).toBe(true)
  })

  it('writes a toggled row into loadAtStartup and saves', async () => {
    const host = await mount()
    toggle(rowInputs(host)[0], true)
    expect(settings.lazyLoad.loadAtStartup).toEqual(['review', 'pinned'])
    toggle(rowInputs(host)[1], false)
    expect(settings.lazyLoad.loadAtStartup).toEqual(['pinned'])
    expect(save).toHaveBeenCalled()
  })

  it('disables the rows while the rule is off, and re-enables them when it is on', async () => {
    const host = await mount()
    const enable = host.querySelector<HTMLInputElement>('.lazy-load-settings-enable input')
    expect(enable?.checked).toBe(true)

    toggle(enable as HTMLInputElement, false)
    expect(settings.lazyLoad.enabled).toBe(false)
    await vi.waitFor(() => expect(rowInputs(host).every((i) => i.disabled)).toBe(true))

    toggle(enable as HTMLInputElement, true)
    expect(settings.lazyLoad.enabled).toBe(true)
    await vi.waitFor(() => expect(rowInputs(host).every((i) => !i.disabled)).toBe(true))
  })
})
