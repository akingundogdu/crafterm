// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { persistence } from '@repositories/persistence.service'
import { settings, state } from '@views/state/state'
import type { SavedNode } from '@repositories/state.types'
import type { TabNode } from '@views/types/types'

// An unloaded tab keeps its layout in dormantRoot while its live root is a placeholder.
// Saving must write that layout back (not the placeholder), with a plain 'idle' status.

let saveState: ReturnType<typeof vi.fn>
beforeEach(() => {
  saveState = vi.fn()
  ;(window as unknown as { crafterm: { send: ReturnType<typeof vi.fn> } }).crafterm = {
    send: saveState
  } as never
  state.tree = []
  settings.lazyLoad = { enabled: true, loadAtStartup: [] }
})

const dormantLayout: SavedNode = {
  type: 'split',
  dir: 'row',
  sizes: [1, 1],
  children: [
    { type: 'leaf', stableId: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001', cwd: '/repo/a', claude: true, claudeSessionId: 's-1' },
    { type: 'leaf', stableId: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002', cwd: '/repo/b' }
  ]
} as SavedNode

function savedTab(): Record<string, unknown> {
  const payload = saveState.mock.calls[0][1] as { tree: Record<string, unknown>[] }
  return payload.tree[0]
}

describe('persistence of lazy-loaded tabs', () => {
  it('writes the dormant layout of an unloaded tab, with status idle', () => {
    const unloaded: TabNode = {
      kind: 'tab',
      id: 't1',
      title: 'Lazy',
      titleLocked: false,
      color: null,
      pinned: false,
      pages: [{ id: 'pg1', title: 'Page 1', root: { type: 'leaf', paneId: '' }, unloaded: true, dormantRoot: dormantLayout }],
      activePageId: 'pg1'
    }
    state.tree = [unloaded]
    persistence.flush()

    const tab = savedTab()
    expect(tab.root).toEqual(dormantLayout)
    expect(tab.status).toBe('idle')
  })

  it('keeps the layout across a save, load and save round trip', () => {
    state.tree = [
      {
        kind: 'tab',
        id: 't1',
        title: 'Lazy',
        titleLocked: false,
        color: null,
        pinned: true,
        pinnedAt: 5,
        pages: [{ id: 'pg1', title: 'Page 1', root: { type: 'leaf', paneId: '' }, unloaded: true, dormantRoot: dormantLayout }],
        activePageId: 'pg1'
      } as TabNode
    ]
    persistence.flush()
    const first = savedTab()

    saveState.mockClear()
    state.tree = [
      {
        kind: 'tab',
        id: 't2',
        title: 'Lazy',
        titleLocked: false,
        color: null,
        pinned: true,
        pinnedAt: 5,
        pages: [
          { id: 'pg2', title: 'Page 1', root: { type: 'leaf', paneId: '' }, unloaded: true, dormantRoot: first.root as SavedNode }
        ],
        activePageId: 'pg2'
      } as TabNode
    ]
    persistence.flush()
    expect(savedTab().root).toEqual(dormantLayout)
  })

  it('writes the lazy-load rule next to the other sidebar settings', () => {
    settings.lazyLoad = { enabled: false, loadAtStartup: ['review', 'none'] }
    persistence.flush()
    const payload = saveState.mock.calls[0][1] as { lazyLoad: unknown }
    expect(payload.lazyLoad).toEqual({ enabled: false, loadAtStartup: ['review', 'none'] })
  })
})
