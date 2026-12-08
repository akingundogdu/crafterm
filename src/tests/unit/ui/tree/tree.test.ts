import { describe, it, expect } from 'vitest'
import {
  firstPaneOf, panesInLayout, layoutContains, splitInLayout, movePaneInLayout, removePaneFromLayout,
  isContainer, findById, findTab, allTabs, findTabByPane, findTabByClaudeSession, findPageByClaudeSession, isDescendant,
  depthOfFolder, projectOf, collectPinnedRoots, makeFolder, makeProject,
  togglePinOn, savedPinnedAt, stampLegacyPins,
  activePage, activeRoot, tabPaneIds, tabHasPane, pageOfPane, activatePageOfPane, isTabUnloaded,
  dormantRoots, singlePage, defaultPageTitle, emptyLayout, savedEmptyPage, applySavedEmptyPage, savedTabPages, savedActivePageIndex,
  nextPageTitle, isEmptyPage, pageFocusPane
} from '@views/tree/tree'
import type { SavedTabNode } from '@repositories/state.types'
import type { LayoutNode, Dir, TabNode, TabPage, SidebarNode, WorktreeNode } from '@views/types/types'

const leaf = (paneId: string): LayoutNode => ({ type: 'leaf', paneId })
const split = (dir: Dir, ...children: LayoutNode[]): LayoutNode => ({ type: 'split', dir, sizes: children.map(() => 1 / children.length), children })
const tab = (id: string, root: LayoutNode, pinned = false): TabNode => ({
  kind: 'tab', id, title: id, titleLocked: false, color: null, pinned,
  pages: [{ id: id + '-pg', title: 'Page 1', root }], activePageId: id + '-pg'
})

describe('LayoutNode helpers', () => {
  it('firstPaneOf returns the first leaf in DFS order', () => {
    expect(firstPaneOf(null)).toBeNull()
    expect(firstPaneOf(leaf('p1'))).toBe('p1')
    expect(firstPaneOf(split('row', leaf('a'), leaf('b')))).toBe('a')
    expect(firstPaneOf(split('row', split('col', leaf('a'), leaf('b')), leaf('c')))).toBe('a')
  })

  it('panesInLayout collects every leaf id', () => {
    expect(panesInLayout(leaf('p1'))).toEqual(['p1'])
    expect(panesInLayout(split('row', leaf('a'), split('col', leaf('b'), leaf('c'))))).toEqual(['a', 'b', 'c'])
  })

  it('layoutContains finds a paneId', () => {
    expect(layoutContains(leaf('a'), 'a')).toBe(true)
    expect(layoutContains(leaf('a'), 'b')).toBe(false)
    expect(layoutContains(split('row', leaf('a'), leaf('b')), 'b')).toBe(true)
  })

  it('splitInLayout splits a leaf into a 2-child split, immutably', () => {
    const input = leaf('a')
    expect(splitInLayout(input, 'a', 'b', 'row')).toEqual({
      type: 'split', dir: 'row', sizes: [0.5, 0.5], children: [{ type: 'leaf', paneId: 'a' }, { type: 'leaf', paneId: 'b' }]
    })
    expect(input.type).toBe('leaf') // not mutated
    expect(splitInLayout(input, 'x', 'b', 'row')).toBe(input) // no-match → same ref
  })

  it('removePaneFromLayout collapses to a lone child + nulls when empty', () => {
    expect(removePaneFromLayout(leaf('a'), 'a')).toBeNull()
    expect(removePaneFromLayout(split('row', leaf('a'), leaf('b')), 'a')).toEqual(leaf('b'))
    const three = removePaneFromLayout(split('row', leaf('a'), leaf('b'), leaf('c')), 'b') as LayoutNode
    expect(three.type).toBe('split')
    expect(panesInLayout(three)).toEqual(['a', 'c'])
  })

  it('movePaneInLayout reorders, short-circuits same-id, nulls a sole leaf', () => {
    const L = split('row', leaf('a'), leaf('b'))
    expect(movePaneInLayout(L, 'a', 'a', 'row', true)).toBe(L) // same id
    expect(movePaneInLayout(leaf('a'), 'a', 'x', 'row', true)).toBeNull() // sole leaf
    const moved = movePaneInLayout(L, 'a', 'b', 'row', false) as LayoutNode
    expect(panesInLayout(moved)).toEqual(['b', 'a'])
  })
})

describe('SidebarNode helpers', () => {
  it('isContainer distinguishes containers from tabs', () => {
    expect(isContainer(tab('t', leaf('p')))).toBe(false)
    expect(isContainer(makeFolder('f', 'F'))).toBe(true)
  })

  it('findById / findTab / allTabs walk the tree', () => {
    const f = makeFolder('f', 'F')
    f.children.push(tab('t1', leaf('p1')))
    const tree: SidebarNode[] = [tab('t0', leaf('p0')), f]
    const loc = findById(tree, 't1')
    expect(loc?.node.id).toBe('t1')
    expect(loc?.parent).toBe(f.children)
    expect(loc?.index).toBe(0)
    expect(findById(tree, 'nope')).toBeNull()
    expect(findTab(tree, 'f')).toBeNull() // a folder isn't a tab
    expect(allTabs(tree).map((t) => t.id)).toEqual(['t0', 't1'])
  })

  it('findTabByPane finds the tab whose layout holds the pane', () => {
    const t1 = tab('t1', split('row', leaf('p1'), leaf('p2')))
    expect(findTabByPane([t1], 'p2')?.id).toBe('t1')
    expect(findTabByPane([t1], 'pX')).toBeNull()
  })

  it('isDescendant / depthOfFolder / projectOf', () => {
    const g = makeFolder('g', 'G')
    g.children.push(tab('t2', leaf('p2')))
    const f = makeFolder('f', 'F')
    f.children.push(g)
    expect(isDescendant(f, 't2')).toBe(true)
    expect(isDescendant(f, 'nope')).toBe(false)
    expect(depthOfFolder([f], 'f')).toBe(1)
    expect(depthOfFolder([f], 'g')).toBe(2)
    const p = makeProject('p', 'P', '/repo')
    p.children.push(tab('t3', leaf('p3')))
    expect(projectOf([p], 't3')?.id).toBe('p')
    expect(projectOf([tab('t0', leaf('p0'))], 't0')).toBeNull()
  })

  it('collectPinnedRoots stops at the outermost pinned node', () => {
    const f = makeFolder('f', 'F')
    f.pinned = true
    f.children.push(tab('t1', leaf('p1'), true))
    expect(collectPinnedRoots([f]).map((n) => n.id)).toEqual(['f']) // inner pinned tab excluded
  })
})

describe('findTabByClaudeSession', () => {
  const never = () => false

  it('matches a live tab via the pane predicate', () => {
    const t = tab('live', split('row', leaf('p1'), leaf('p2')))
    const tree: SidebarNode[] = [t]
    // pane p2 carries the session
    expect(findTabByClaudeSession(tree, 'sess-1', (id) => id === 'p2')?.id).toBe('live')
    expect(findTabByClaudeSession(tree, 'sess-1', never)).toBeNull()
  })

  it('matches an archived tab via its dormantRoot session id (nested)', () => {
    const archived: TabNode = {
      kind: 'tab', id: 'arch', title: 'arch', titleLocked: false, color: null, pinned: false,
      status: 'archived',
      activePageId: 'arch-pg',
      pages: [{
        id: 'arch-pg', title: 'Page 1',
        root: { type: 'leaf', paneId: '' },
        dormantRoot: {
          type: 'split', dir: 'row', sizes: [1, 1],
          children: [
            { type: 'leaf', stableId: 's1' },
            { type: 'leaf', stableId: 's2', claude: true, claudeSessionId: 'sess-9' }
          ]
        }
      }]
    }
    const f = makeFolder('wt', 'worktree')
    f.children.push(archived)
    // Archived tabs are matched by the serialized id, never by the (empty) live pane.
    expect(findTabByClaudeSession([f], 'sess-9', never)?.id).toBe('arch')
    expect(findTabByClaudeSession([f], 'sess-nope', never)).toBeNull()
  })
})

describe('pin times', () => {
  it('togglePinOn pins with the given time and unpin drops the stamp', () => {
    const t = tab('t', leaf('p'))
    togglePinOn(t, 1000)
    expect(t.pinned).toBe(true)
    expect(t.pinnedAt).toBe(1000)

    togglePinOn(t, 2000)
    expect(t.pinned).toBe(false)
    expect(t).not.toHaveProperty('pinnedAt')
  })

  it('savedPinnedAt keeps only numbers', () => {
    expect(savedPinnedAt(1700000000000)).toBe(1700000000000)
    expect(savedPinnedAt('5')).toBeUndefined()
    expect(savedPinnedAt(null)).toBeUndefined()
    expect(savedPinnedAt(undefined)).toBeUndefined()
  })

  it('stampLegacyPins stamps unstamped pins in pre-order tree order, below real times', () => {
    const real = 1700000000000
    const folder = makeFolder('f', 'F')
    folder.children.push({ ...tab('a', leaf('pa')), pinned: true }, tab('b', leaf('pb')))
    const wt: WorktreeNode = {
      kind: 'worktree',
      id: 'w',
      name: 'W',
      branch: 'w',
      worktreePath: '/w',
      color: null,
      collapsed: false,
      pinned: true,
      children: [{ ...tab('d', leaf('pd')), pinned: true }]
    }
    const tree: SidebarNode[] = [
      folder,
      { ...tab('c', leaf('pc')), pinned: true },
      wt,
      { ...tab('e', leaf('pe')), pinned: true, pinnedAt: real }
    ]

    const out = stampLegacyPins(tree)
    const flat: SidebarNode[] = []
    const walk = (nodes: SidebarNode[]): void => {
      for (const n of nodes) {
        flat.push(n)
        if (isContainer(n)) walk(n.children)
      }
    }
    walk(out)
    const stamps = Object.fromEntries(flat.filter((n) => n.pinned).map((n) => [n.id, n.pinnedAt]))

    expect(stamps).toEqual({ a: 1, c: 2, w: 3, d: 4, e: real })
    expect(out).toBe(tree) // stamps the live nodes in place, keeping node identity
    expect(out[1]).toBe(tree[1])
  })
})

describe('tab pages', () => {
  // A tab with two pages: page A (p1, p2) and page B (p3).
  const twoPages = (): TabNode => ({
    kind: 'tab', id: 't', title: 't', titleLocked: false, color: null, pinned: false,
    pages: [
      { id: 'A', title: 'Page 1', root: split('row', leaf('p1'), leaf('p2')) },
      { id: 'B', title: 'Page 2', root: leaf('p3') }
    ],
    activePageId: 'B'
  })

  it('singlePage makes one default-titled page that is active', () => {
    const fields = singlePage(leaf('p1'))
    expect(fields.pages).toHaveLength(1)
    expect(fields.pages[0].title).toBe(defaultPageTitle(1))
    expect(fields.pages[0].title).toBe('Page 1')
    expect(fields.activePageId).toBe(fields.pages[0].id)
  })

  it('activePage follows activePageId and falls back to the first page', () => {
    const t = twoPages()
    expect(activePage(t).id).toBe('B')
    expect(activeRoot(t)).toEqual(leaf('p3'))
    t.activePageId = 'gone'
    expect(activePage(t).id).toBe('A')
  })

  it('collects panes over every page and finds the page of a pane', () => {
    const t = twoPages()
    expect(tabPaneIds(t)).toEqual(['p1', 'p2', 'p3'])
    expect(tabHasPane(t, 'p2')).toBe(true)
    expect(tabHasPane(t, 'p9')).toBe(false)
    expect(pageOfPane(t, 'p2')?.id).toBe('A')
    expect(pageOfPane(t, 'p9')).toBeNull()
    expect(findTabByPane([t], 'p1')?.id).toBe('t')
  })

  it('leaves out the empty placeholder leaf of a dormant page', () => {
    const t = twoPages()
    t.pages[1] = { id: 'B', title: 'Page 2', root: emptyLayout(), unloaded: true, dormantRoot: { type: 'leaf' } }
    expect(tabPaneIds(t)).toEqual(['p1', 'p2'])
  })

  it('activatePageOfPane switches to the page that holds the pane', () => {
    const t = twoPages()
    activatePageOfPane(t, 'p1')
    expect(t.activePageId).toBe('A')
    activatePageOfPane(t, 'p9')
    expect(t.activePageId).toBe('A')
  })

  it('a tab is unloaded only when every page is unloaded', () => {
    const t = twoPages()
    expect(isTabUnloaded(t)).toBe(false)
    t.pages[0].unloaded = true
    expect(isTabUnloaded(t)).toBe(false)
    t.pages[1].unloaded = true
    expect(isTabUnloaded(t)).toBe(true)
  })

  it('dormantRoots lists the saved layouts of dormant pages only', () => {
    const t = twoPages()
    expect(dormantRoots(t)).toEqual([])
    t.pages[1].dormantRoot = { type: 'leaf', stableId: 's3' }
    expect(dormantRoots(t)).toEqual([{ type: 'leaf', stableId: 's3' }])
  })

  it('finds a Claude session kept in the dormant layout of an unloaded second page', () => {
    const t = twoPages()
    t.pages[1] = {
      id: 'B', title: 'Page 2', root: emptyLayout(), unloaded: true,
      dormantRoot: { type: 'leaf', claude: true, claudeSessionId: 'sess-b' }
    }
    expect(findTabByClaudeSession([t], 'sess-b', () => false)?.id).toBe('t')
    expect(findTabByClaudeSession([t], 'sess-a', (id) => id === 'p2')?.id).toBe('t')
    expect(findTabByClaudeSession([t], 'none', () => false)).toBeNull()
  })

  it('returns the page that holds a Claude session, not only the tab', () => {
    const t = twoPages()
    t.pages[1] = {
      id: 'B', title: 'Page 2', root: emptyLayout(), unloaded: true,
      dormantRoot: { type: 'leaf', claude: true, claudeSessionId: 'sess-b' }
    }
    expect(findPageByClaudeSession([t], 'sess-b', () => false)?.page.id).toBe('B')
    const live = findPageByClaudeSession([t], 'sess-a', (id) => id === 'p2')
    expect([live?.tab.id, live?.page.id]).toEqual(['t', t.pages[0].id])
    expect(findPageByClaudeSession([t], 'none', () => false)).toBeNull()
  })
})

describe('page titles, empty pages and focus', () => {
  const tabOf = (titles: string[]): TabNode => ({
    kind: 'tab', id: 't', title: 't', titleLocked: false, color: null, pinned: false,
    pages: titles.map((title, i) => ({ id: 'pg' + i, title, root: leaf('p' + i) })),
    activePageId: 'pg0'
  })

  it('nextPageTitle numbers from the page position and skips taken titles', () => {
    expect(nextPageTitle(tabOf(['Page 1']))).toBe('Page 2')
    expect(nextPageTitle(tabOf(['Page 1', 'Page 3']))).toBe('Page 4')
    expect(nextPageTitle(tabOf(['Build', 'Page 3']))).toBe('Page 4')
    expect(nextPageTitle(tabOf(['Build', 'Tests']))).toBe('Page 3')
  })

  it('isEmptyPage is true only for a live page without panes', () => {
    expect(isEmptyPage({ id: 'a', title: 'a', root: emptyLayout() })).toBe(true)
    expect(isEmptyPage({ id: 'a', title: 'a', root: leaf('p1') })).toBe(false)
    expect(isEmptyPage({ id: 'a', title: 'a', root: emptyLayout(), unloaded: true, dormantRoot: { type: 'leaf' } })).toBe(false)
    expect(isEmptyPage({ id: 'a', title: 'a', root: emptyLayout(), dormantRoot: { type: 'leaf' } })).toBe(false)
  })

  it('pageFocusPane prefers the last focused pane still on the page', () => {
    const page = { id: 'a', title: 'a', root: split('row', leaf('p1'), leaf('p2')), lastPaneId: 'p2' }
    expect(pageFocusPane(page)).toBe('p2')
    page.lastPaneId = 'gone'
    expect(pageFocusPane(page)).toBe('p1')
    expect(pageFocusPane({ id: 'b', title: 'b', root: emptyLayout() })).toBeNull()
  })
})

describe('saved tab pages', () => {
  const saved = (over: Partial<SavedTabNode>): SavedTabNode => ({
    kind: 'tab', title: 't', titleLocked: false, color: null, pinned: false,
    root: { type: 'leaf', stableId: 'root' },
    ...over
  })

  it('reads a tab saved before pages as one default page holding root', () => {
    expect(savedTabPages(saved({}))).toEqual([{ title: 'Page 1', root: { type: 'leaf', stableId: 'root' } }])
  })

  it('reads the pages list when present and fills a missing title', () => {
    const pages = savedTabPages(
      saved({
        pages: [
          { title: 'Main', root: { type: 'leaf', stableId: 'a' } },
          { title: '', root: { type: 'leaf', stableId: 'b' } }
        ]
      })
    )
    expect(pages).toEqual([
      { title: 'Main', root: { type: 'leaf', stableId: 'a' } },
      { title: 'Page 2', root: { type: 'leaf', stableId: 'b' } }
    ])
  })

  it('drops malformed page entries and falls back to root when none is left', () => {
    const broken = saved({ pages: [null, { title: 'x' }] as unknown as SavedTabNode['pages'] })
    expect(savedTabPages(broken)).toEqual([{ title: 'Page 1', root: { type: 'leaf', stableId: 'root' } }])
  })

  it('clamps the saved active page index', () => {
    expect(savedActivePageIndex(saved({ activePage: 1 }), 2)).toBe(1)
    expect(savedActivePageIndex(saved({ activePage: 2 }), 2)).toBe(0)
    expect(savedActivePageIndex(saved({ activePage: -1 }), 2)).toBe(0)
    expect(savedActivePageIndex(saved({ activePage: 0.5 }), 2)).toBe(0)
    expect(savedActivePageIndex(saved({}), 2)).toBe(0)
  })
})

describe('empty page with a resumable Claude session', () => {
  const emptyPage = (): TabPage => ({ id: 'E', title: 'Page 2', root: emptyLayout() })

  it('saves the plain empty marker when nothing can be resumed', () => {
    expect(savedEmptyPage(emptyPage())).toEqual({ type: 'leaf', empty: true })
  })

  it('round-trips the session id and directory through the saved leaf', () => {
    const page = { ...emptyPage(), resumeClaudeSessionId: 'sess-1', resumeCwd: '/w' }
    const saved = savedEmptyPage(page)
    expect(saved).toEqual({ type: 'leaf', empty: true, claudeSessionId: 'sess-1', cwd: '/w' })
    const restored = emptyPage()
    applySavedEmptyPage(restored, saved)
    expect([restored.resumeClaudeSessionId, restored.resumeCwd]).toEqual(['sess-1', '/w'])
  })

  it('reads nothing from a saved layout that is not an empty page', () => {
    const page = emptyPage()
    applySavedEmptyPage(page, { type: 'leaf', claude: true, claudeSessionId: 'sess-2' })
    expect(page.resumeClaudeSessionId).toBeUndefined()
  })
})
