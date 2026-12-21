import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { TabNode } from '@views/types/types'

const selectPage = vi.fn()
const addEmptyPage = vi.fn()
const movePage = vi.fn()
const renamePage = vi.fn()
const confirmAndUnloadPage = vi.fn()
const confirmAndClosePage = vi.fn()
const claudeStatus = new Map<string, 'in-progress' | 'question' | 'idle'>()
let sideBySide = false

vi.mock('@views/commands/commands', () => ({
  selectPage: (tabId: string, pageId: string) => selectPage(tabId, pageId),
  addEmptyPage: (tabId: string) => addEmptyPage(tabId),
  movePage: (tabId: string, pageId: string, to: number) => movePage(tabId, pageId, to),
  renamePage: (tabId: string, pageId: string) => renamePage(tabId, pageId),
  confirmAndUnloadPage: (tabId: string, pageId: string) => confirmAndUnloadPage(tabId, pageId),
  confirmAndClosePage: (tabId: string, pageId: string) => confirmAndClosePage(tabId, pageId),
  isLoadedPage: (page: { unloaded?: boolean; root: { type: string; paneId?: string } }) =>
    !page.unloaded && !(page.root.type === 'leaf' && page.root.paneId === '')
}))
vi.mock('@views/components/context-menu/context-menu', () => ({ showContextMenu: vi.fn() }))
vi.mock('@views/screens/sidebar/sidebar.store', () => ({
  // Most active status among the panes: in-progress > question > idle.
  claudeStatusOfPanes: (ids: string[]) => {
    const all = ids.map((id) => claudeStatus.get(id)).filter(Boolean)
    if (all.includes('in-progress')) return 'in-progress'
    if (all.includes('question')) return 'question'
    return all.length ? 'idle' : null
  }
}))
vi.mock('@views/screens/content/content.store', () => ({ isSideBySide: () => sideBySide }))
const state = { tree: [] as TabNode[], activeTabId: null as string | null }
vi.mock('@views/state/spine', () => ({ state }))

const { default: store, pageChipsOf, pageBadge, chipClass, pageMenuItems } = await import(
  '@views/screens/content/components/page-strip.store'
)

const tabWithPages = (): TabNode => ({
  kind: 'tab',
  id: 't1',
  title: 't1',
  titleLocked: false,
  color: null,
  pinned: false,
  pages: [
    { id: 'A', title: 'Page 1', root: { type: 'leaf', paneId: 'p1' } },
    { id: 'B', title: 'Build', root: { type: 'leaf', paneId: 'p2' } },
    { id: 'C', title: 'Page 3', root: { type: 'leaf', paneId: '' }, unloaded: true, dormantRoot: { type: 'leaf' } }
  ],
  activePageId: 'B'
})

beforeEach(() => {
  vi.clearAllMocks()
  claudeStatus.clear()
  sideBySide = false
  state.tree = []
  state.activeTabId = null
  store.refresh()
})

describe('page chips', () => {
  it('lists every page in order with its active and unloaded state', () => {
    const chips = pageChipsOf(tabWithPages())
    expect(chips.map((c) => [c.id, c.title, c.isActive, c.isUnloaded])).toEqual([
      ['A', 'Page 1', false, false],
      ['B', 'Build', true, false],
      ['C', 'Page 3', false, true]
    ])
  })

  it('badges a page from its own Claude panes only', () => {
    claudeStatus.set('p1', 'question')
    claudeStatus.set('p2', 'in-progress')
    const chips = pageChipsOf(tabWithPages())
    expect(chips.map((c) => c.badge)).toEqual(['waiting', 'working', null])
  })

  it('maps Claude states to badges and classes', () => {
    expect(pageBadge('question')).toBe('waiting')
    expect(pageBadge('in-progress')).toBe('working')
    expect(pageBadge('idle')).toBeNull()
    expect(pageBadge(null)).toBeNull()
    expect(chipClass({ id: 'x', title: 'x', isActive: true, isUnloaded: true, badge: 'waiting' })).toBe(
      'page-strip-chip page-strip-chip-active page-strip-chip-unloaded page-strip-chip-waiting'
    )
  })
})

describe('page strip store', () => {
  it('is hidden without an active tab, in the side-by-side view, and for an archived tab', () => {
    expect(store.tabId).toBeNull()
    state.tree = [tabWithPages()]
    state.activeTabId = 't1'
    sideBySide = true
    store.refresh()
    expect(store.tabId).toBeNull()
    sideBySide = false
    state.tree[0].status = 'archived'
    store.refresh()
    expect(store.tabId).toBeNull()
  })

  it('shows the active tab and sends clicks to the page commands', () => {
    state.tree = [tabWithPages()]
    state.activeTabId = 't1'
    store.refresh()
    expect(store.tabId).toBe('t1')
    expect(store.chips).toHaveLength(3)
    store.open('A')
    expect(selectPage).toHaveBeenCalledWith('t1', 'A')
    store.add()
    expect(addEmptyPage).toHaveBeenCalledWith('t1')
  })
})

describe('page strip actions', () => {
  beforeEach(() => {
    state.tree = [tabWithPages()]
    state.activeTabId = 't1'
    store.refresh()
  })

  it('moves a dragged chip to the position of the chip it is dropped on', () => {
    store.dragStart('C')
    store.dropOn('A')
    expect(movePage).toHaveBeenCalledWith('t1', 'C', 0)
  })

  it('ignores a drop on the dragged chip itself and a drop after the drag ended', () => {
    store.dragStart('B')
    store.dropOn('B')
    store.dragStart('A')
    store.dragEnd()
    store.dropOn('C')
    expect(movePage).not.toHaveBeenCalled()
  })

  it('offers Unload only for a page whose terminals run', () => {
    const labels = (pageId: string) => pageMenuItems('t1', pageId).map((i) => i.label)
    expect(labels('A')).toEqual(['Rename page', 'Unload page', 'Close page'])
    expect(labels('C')).toEqual(['Rename page', 'Close page'])
    expect(pageMenuItems('t1', 'missing')).toEqual([])
  })

  it('runs the page commands from the menu', () => {
    const [rename, unload, close] = pageMenuItems('t1', 'A')
    rename.run?.()
    unload.run?.()
    close.run?.()
    expect(renamePage).toHaveBeenCalledWith('t1', 'A')
    expect(confirmAndUnloadPage).toHaveBeenCalledWith('t1', 'A')
    expect(confirmAndClosePage).toHaveBeenCalledWith('t1', 'A')
  })
})
