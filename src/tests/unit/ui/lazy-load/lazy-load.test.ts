import { describe, it, expect } from 'vitest'
import {
  DEFAULT_LAZY_LOAD,
  parseLazyLoad,
  shouldLoadAtStartup,
  savedLayoutHasPopout,
  savedLayoutTaskIds,
  isLoadedTab,
  tabIsPinnedInTree
} from '@views/lazy-load/lazy-load'
import { findTabByClaudeSession } from '@views/tree/tree'
import type { SidebarNode, TabNode } from '@views/types/types'
import type { SavedNode } from '@repositories/state.types'

const rule = (enabled: boolean, loadAtStartup: string[] = []) => ({ enabled, loadAtStartup })
const none = { hasPopout: false, pinned: false, status: null }

describe('shouldLoadAtStartup', () => {
  it('loads everything when lazy loading is disabled', () => {
    expect(shouldLoadAtStartup(none, rule(false))).toBe(true)
    expect(shouldLoadAtStartup({ hasPopout: false, pinned: false, status: 'review' }, rule(false, []))).toBe(true)
  })

  it('always loads a tab with a pop-out, whatever the list says', () => {
    expect(shouldLoadAtStartup({ ...none, hasPopout: true }, rule(true, []))).toBe(true)
  })

  it('does not load a plain unlisted tab when enabled', () => {
    expect(shouldLoadAtStartup(none, rule(true, []))).toBe(false)
  })

  it('loads a pinned tab only when "pinned" is listed', () => {
    const pinned = { ...none, pinned: true }
    expect(shouldLoadAtStartup(pinned, rule(true, ['pinned']))).toBe(true)
    expect(shouldLoadAtStartup(pinned, rule(true, ['review']))).toBe(false)
  })

  it('loads a tab whose work status is listed, and not one whose status is not', () => {
    const review = { ...none, status: 'review' }
    expect(shouldLoadAtStartup(review, rule(true, ['review']))).toBe(true)
    expect(shouldLoadAtStartup(review, rule(true, ['progress']))).toBe(false)
  })

  it('loads a tab without a status only when "none" is listed', () => {
    expect(shouldLoadAtStartup(none, rule(true, ['none']))).toBe(true)
    expect(shouldLoadAtStartup({ ...none, status: 'review' }, rule(true, ['none']))).toBe(false)
  })
})

describe('parseLazyLoad', () => {
  it('keeps the defaults for a missing or non-object value', () => {
    expect(parseLazyLoad(undefined)).toEqual(DEFAULT_LAZY_LOAD)
    expect(parseLazyLoad(null)).toEqual(DEFAULT_LAZY_LOAD)
    expect(parseLazyLoad('yes')).toEqual(DEFAULT_LAZY_LOAD)
  })

  it('reads a valid rule', () => {
    expect(parseLazyLoad({ enabled: false, loadAtStartup: ['review', 'none', 'pinned'] })).toEqual({
      enabled: false,
      loadAtStartup: ['review', 'none', 'pinned']
    })
  })

  it('falls back field by field and drops non-string and duplicate entries', () => {
    expect(parseLazyLoad({ enabled: 'no', loadAtStartup: 'review' })).toEqual({ enabled: true, loadAtStartup: [] })
    expect(parseLazyLoad({ enabled: false })).toEqual({ enabled: false, loadAtStartup: [] })
    expect(parseLazyLoad({ loadAtStartup: ['a', 3, 'a', null, 'b'] })).toEqual({
      enabled: true,
      loadAtStartup: ['a', 'b']
    })
  })
})

describe('saved layout helpers', () => {
  const leaf = (over: Record<string, unknown> = {}): SavedNode => ({ type: 'leaf', ...over }) as SavedNode
  const split = (...children: SavedNode[]): SavedNode =>
    ({ type: 'split', dir: 'row', sizes: children.map(() => 1), children }) as SavedNode

  it('finds a pop-out leaf at any depth', () => {
    expect(savedLayoutHasPopout(leaf())).toBe(false)
    expect(savedLayoutHasPopout(split(leaf(), leaf({ popout: { bounds: {} } })))).toBe(true)
    expect(savedLayoutHasPopout(split(split(leaf(), leaf({ popout: {} }))))).toBe(true)
  })

  it('collects the ticket of each leaf, preferring tickets[0] over the legacy dailyTaskId', () => {
    const layout = split(
      leaf({ tickets: ['t-1', 't-9'] }),
      leaf({ dailyTaskId: 't-2' }),
      split(leaf({ tickets: ['t-3'], dailyTaskId: 't-x' }), leaf())
    )
    expect(savedLayoutTaskIds(layout)).toEqual(['t-1', 't-2', 't-3'])
  })
})

describe('tab state helpers', () => {
  const tab = (id: string, over: Partial<TabNode> = {}): TabNode =>
    ({
      kind: 'tab',
      id,
      title: id,
      titleLocked: false,
      color: null,
      pinned: false,
      pages: [{ id: id + '-pg', title: 'Page 1', root: { type: 'leaf', paneId: id } }],
      activePageId: id + '-pg',
      ...over
    }) as TabNode
  // A page whose terminals are not running: its layout is kept in dormantRoot.
  const unloadedPage = (id: string, dormantRoot?: SavedNode): Partial<TabNode> => ({
    pages: [{ id: id + '-pg', title: 'Page 1', root: { type: 'leaf', paneId: '' }, unloaded: true, dormantRoot }],
    activePageId: id + '-pg'
  })
  const folder = (id: string, pinned: boolean, children: SidebarNode[]): SidebarNode =>
    ({ kind: 'folder', id, name: id, color: null, collapsed: false, pinned, children }) as SidebarNode

  it('treats only a running tab as loaded', () => {
    expect(isLoadedTab(tab('a'))).toBe(true)
    expect(isLoadedTab(tab('a', unloadedPage('a')))).toBe(false)
    expect(isLoadedTab(tab('a', { status: 'archived' }))).toBe(false)
  })

  it('detects a pinned tab, or a tab inside a pinned container at any depth', () => {
    const tree = [
      tab('loose', { pinned: true }),
      folder('open', false, [tab('plain')]),
      folder('pinnedOuter', true, [folder('inner', false, [tab('nested')])])
    ]
    expect(tabIsPinnedInTree(tree, 'loose')).toBe(true)
    expect(tabIsPinnedInTree(tree, 'plain')).toBe(false)
    expect(tabIsPinnedInTree(tree, 'nested')).toBe(true)
    expect(tabIsPinnedInTree(tree, 'missing')).toBe(false)
  })

  it('finds an unloaded tab by a Claude session id kept in its dormant layout', () => {
    const dormant = { type: 'leaf', claudeSessionId: 'sess-1' } as SavedNode
    const tree = [folder('f', false, [tab('u', unloadedPage('u', dormant))])]
    expect(findTabByClaudeSession(tree, 'sess-1', () => false)?.id).toBe('u')
    expect(findTabByClaudeSession(tree, 'other', () => false)).toBeNull()
  })
})
