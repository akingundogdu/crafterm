// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@views/state/spine', () => ({ uid: (prefix: string) => prefix + Math.random() }))
vi.mock('@views/components/context-menu/context-menu', () => ({ showContextMenu: vi.fn() }))

const { mountTree } = await import('@views/components/tree/tree')
const { default: TreePanelView } = await import('@views/components/tree/tree.view')
import type { TreeCallbacks, TreeRow } from '@views/components/tree/tree.types'

const callbacks: TreeCallbacks = {
  onSelect: vi.fn(),
  onActivate: vi.fn(),
  onToggle: vi.fn(),
  onRename: vi.fn(),
  onMove: vi.fn(),
  onColor: vi.fn(),
  onSetGroup: vi.fn(),
  menu: () => []
}

const leaf = (id: string, label: string): TreeRow => ({ id, label, isContainer: false, collapsed: false })

describe('tree re-mount', () => {
  let host: HTMLElement
  const labels = (): string[] => [...host.querySelectorAll('.crtree-label')].map((el) => el.textContent ?? '')

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    host.remove()
  })

  it('disposes the replaced view on every rebuild, so old rows do not pile up', async () => {
    const render = vi.spyOn(TreePanelView.prototype, 'render')
    const dispose = vi.spyOn(TreePanelView.prototype, 'dispose')
    const panel = mountTree(host, callbacks)
    panel.setSections([{ id: 's', rows: [leaf('a', 'apple'), leaf('b', 'banana')] }])

    for (const query of ['a', 'ap', 'app', '']) panel.setFilter(query)

    await new Promise((resolve) => setTimeout(resolve, 5))

    expect(render.mock.calls.length).toBeGreaterThan(2)
    expect(dispose).toHaveBeenCalledTimes(render.mock.calls.length - 1)
    expect(new Set(dispose.mock.contexts).size).toBe(dispose.mock.calls.length)
  })

  it('takes each replaced row out of its list, so gea does not keep it registered', async () => {
    const panel = mountTree(host, callbacks)
    const apple: TreeRow = { ...leaf('a', 'apple'), badges: [{ kind: 'count', text: '3' }] }
    panel.setSections([{ id: 's', rows: [apple, leaf('b', 'banana')] }])
    const replaced = host.querySelector('.crtree-rows')
    const card = host.querySelector('[data-tree-id="a"]')
    expect(replaced?.querySelectorAll('.crtree-card')).toHaveLength(2)
    expect(card?.querySelectorAll('.crtree-badge')).toHaveLength(1)

    panel.setFilter('ban')
    await Promise.resolve()
    await Promise.resolve()

    expect(replaced?.querySelectorAll('.crtree-card')).toHaveLength(0)
    expect(card?.querySelectorAll('.crtree-badge')).toHaveLength(0)
    expect(labels()).toEqual(['banana'])
  })

  it('shows the matching rows after each filter change and all rows once it is cleared', () => {
    const panel = mountTree(host, callbacks)
    panel.setSections([{ id: 's', rows: [leaf('a', 'apple'), leaf('b', 'banana')] }])
    panel.setFilter('ban')
    expect(labels()).toEqual(['banana'])
    panel.setFilter('')
    expect(labels()).toEqual(['apple', 'banana'])
    expect(host.querySelectorAll('.crtree-root')).toHaveLength(1)
  })

  it('still renames a row through the inline input', async () => {
    const panel = mountTree(host, callbacks)
    panel.setSections([{ id: 's', rows: [leaf('a', 'apple')] }])
    panel.beginRename('a')
    await Promise.resolve()
    const input = host.querySelector<HTMLInputElement>('.crtree-rename')
    expect(input).not.toBeNull()
    if (!input) return
    input.value = 'pear'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(callbacks.onRename).toHaveBeenCalledTimes(1)
    expect(callbacks.onRename).toHaveBeenCalledWith('a', 'pear')
    expect(host.querySelector('.crtree-rename')).toBeNull()
  })
})
