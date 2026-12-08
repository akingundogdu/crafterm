import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { TabNode } from '@views/types/types'

const selectPage = vi.fn()
const selectPane = vi.fn()

vi.mock('@views/commands/commands', () => ({
  selectPage: (tabId: string, pageId: string) => selectPage(tabId, pageId),
  selectPane: (paneId: string) => selectPane(paneId),
  splitProjectRight: vi.fn(),
  openLink: vi.fn(),
  openMarkdownFile: vi.fn(),
  openNote: vi.fn()
}))
vi.mock('@views/pane/pane', () => ({ buildPaneMenu: () => [] }))
vi.mock('@services', () => ({ notebookService: { tree: async () => [] } }))
vi.mock('@repositories', () => ({ bookmarkRepo: { getAll: () => [] }, accountRepo: { getAll: () => [] } }))
vi.mock('@views/screens/sidebar/sidebar', () => ({ actionMenuSearchEntries: () => [] }))
const panes = new Map<string, { id: string; title: string; cwd: string; branch: string; plans: [] }>()
const state = { tree: [] as TabNode[], activePaneId: null as string | null }
vi.mock('@views/state/spine', () => ({ state, panes }))

const { pageEntries, buildGlobalSearchIndex, SOURCE_LABEL } = await import(
  '@views/screens/pickers/global-search/global-search.store'
)

const tab = (id: string, pages: TabNode['pages'], extra: Partial<TabNode> = {}): TabNode => ({
  kind: 'tab',
  id,
  title: id + ' title',
  titleLocked: false,
  color: null,
  pinned: false,
  pages,
  activePageId: pages[0].id,
  ...extra
})

const twoPages = (): TabNode =>
  tab('t1', [
    { id: 'A', title: 'Page 1', root: { type: 'leaf', paneId: 'p1' } },
    { id: 'B', title: 'Build', root: { type: 'leaf', paneId: '' }, unloaded: true, dormantRoot: { type: 'leaf' } }
  ])

beforeEach(() => {
  vi.clearAllMocks()
  panes.clear()
  state.tree = []
})

describe('global search: tab pages', () => {
  it('lists every page of a tab with more than one page, marking unloaded ones', () => {
    const entries = pageEntries([twoPages()])
    expect(entries.map((e) => [e.source, e.label, e.detail])).toEqual([
      ['page', 'Page 1', 't1 title'],
      ['page', 'Build', 't1 title · unloaded']
    ])
  })

  it('skips single-page tabs and archived tabs', () => {
    const single = tab('t2', [{ id: 'S', title: 'Page 1', root: { type: 'leaf', paneId: 'p9' } }])
    const archived = { ...twoPages(), id: 't3', status: 'archived' as const }
    expect(pageEntries([single, archived])).toEqual([])
  })

  it('opens the picked page through selectPage', () => {
    pageEntries([twoPages()])[1].open()
    expect(selectPage).toHaveBeenCalledWith('t1', 'B')
  })

  it('has a badge label for the page source', () => {
    expect(SOURCE_LABEL.page).toBe('PAGE')
  })

  it('puts the page title in a pane entry when its tab has more than one page', async () => {
    state.tree = [twoPages()]
    panes.set('p1', { id: 'p1', title: 'zsh', cwd: '/w', branch: 'main', plans: [] })
    const entries = await buildGlobalSearchIndex()
    const pane = entries.find((e) => e.source === 'pane')
    expect(pane?.detail).toBe('t1 title · Page 1 · /w · main')
    expect(entries.filter((e) => e.source === 'page')).toHaveLength(2)
  })

  it('keeps a pane entry without a page title for a single-page tab', async () => {
    state.tree = [tab('t2', [{ id: 'S', title: 'Page 1', root: { type: 'leaf', paneId: 'p9' } }])]
    panes.set('p9', { id: 'p9', title: 'zsh', cwd: '/w', branch: '', plans: [] })
    const entries = await buildGlobalSearchIndex()
    expect(entries.find((e) => e.source === 'pane')?.detail).toBe('t2 title · /w')
  })
})
