import { describe, it, expect, vi, afterEach } from 'vitest'
import type { FolderNode, SidebarNode, TabNode } from '@views/types/types'
import type { SavedTabNode } from '@repositories/state.types'
import { byDate, flattenNodes, ORDER_STEP } from '@views/tree/date-order'
import { dateUndatedNodes, earliestDate, savedTabSessionIds, stampCreationDates } from '@views/tree/date-migration'

const T = 1_798_000_000_000

const tab = (id: string, createdAt = 0): TabNode => ({
  kind: 'tab',
  id,
  title: id,
  titleLocked: false,
  color: null,
  pinned: false,
  createdAt,
  pages: [{ id: id + '-pg', title: 'Page 1', root: { type: 'leaf', paneId: '' } }],
  activePageId: id + '-pg'
})
const folder = (id: string, children: SidebarNode[], createdAt = 0): FolderNode => ({
  kind: 'folder',
  id,
  name: id,
  color: null,
  collapsed: false,
  pinned: false,
  createdAt,
  children
})
const datesOf = (tree: SidebarNode[]): Record<string, number> =>
  Object.fromEntries(flattenNodes(tree).map((n) => [n.id, n.createdAt]))

describe('session ids of a saved tab', () => {
  it('takes the Claude session and the stable id of every leaf on every page, once', () => {
    const saved: SavedTabNode = {
      kind: 'tab',
      title: 't',
      titleLocked: false,
      color: null,
      pinned: false,
      root: { type: 'leaf' },
      pages: [
        {
          title: 'Page 1',
          root: {
            type: 'split',
            dir: 'row',
            sizes: [1, 1],
            children: [
              { type: 'leaf', stableId: 's1', claudeSessionId: 'c1' },
              { type: 'leaf', stableId: 's2', claudeSessionId: 's2' }
            ]
          }
        },
        { title: 'Page 2', root: { type: 'leaf', empty: true, claudeSessionId: 'c3' } }
      ]
    }
    expect(savedTabSessionIds(saved)).toEqual(['c1', 's1', 's2', 'c3'])
  })

  it('reads a tab saved with a root only', () => {
    const saved: SavedTabNode = {
      kind: 'tab', title: 't', titleLocked: false, color: null, pinned: false, root: { type: 'leaf', stableId: 's1' }
    }
    expect(savedTabSessionIds(saved)).toEqual(['s1'])
  })

  it('finds none in a tab without a layout, instead of failing the restore', () => {
    const damaged = { kind: 'tab', title: 't' } as unknown as SavedTabNode
    expect(savedTabSessionIds(damaged)).toEqual([])
  })
})

describe('earliestDate', () => {
  it('is the earliest date found, and none when no id is known', () => {
    expect(earliestDate(['a', 'b', 'x'], { a: 30, b: 20 })).toBe(20)
    expect(earliestDate(['x', 'constructor'], { a: 30 })).toBeUndefined()
  })
})

describe('stampCreationDates', () => {
  it('gives a found tab its date and puts the others right after what came before them', () => {
    const tree = [tab('t1'), folder('f1', []), tab('lost'), tab('old'), folder('f2', []), tab('t2')]
    const found: Record<string, number> = { t1: T + 100, old: T, t2: T + 200 }
    stampCreationDates(tree, (t) => found[t.id])
    expect(datesOf(tree)).toEqual({
      t1: T + 100,
      f1: T + 100 + ORDER_STEP,
      lost: T + 100 + 2 * ORDER_STEP,
      old: T,
      f2: T + 100 + 3 * ORDER_STEP,
      t2: T + 200
    })
    expect(byDate(tree).map((n) => n.id)).toEqual(['old', 't1', 'f1', 'lost', 'f2', 't2'])
  })

  it('numbers nodes with no dated node before them in tree order, over all lists', () => {
    const tree = [folder('f1', [tab('a'), tab('b')]), folder('f2', [tab('dated'), tab('c')]), tab('d')]
    stampCreationDates(tree, (t) => (t.id === 'dated' ? T : undefined))
    expect(datesOf(tree)).toEqual({ f1: 1, a: 2, b: 3, f2: 4, dated: T, c: T + ORDER_STEP, d: 5 })
  })

  it('leaves dated nodes alone and counts a dragged position as their place', () => {
    const dragged = { ...tab('dragged', T), orderAt: T + 500 }
    const tree = [dragged, tab('next')]
    stampCreationDates(tree, () => T + 1)
    expect(dragged).toMatchObject({ createdAt: T, orderAt: T + 500 })
    stampCreationDates([dragged, tree[1]], () => T + 2)
    expect(tree[1].createdAt).toBe(T + 1)
    const other = [dragged, tab('lost')]
    stampCreationDates(other, () => undefined)
    expect(other[1].createdAt).toBe(T + 500 + ORDER_STEP)
  })
})

describe('dateUndatedNodes', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  const sessions = new Map([['a', ['s1', 's2']], ['b', ['s3']], ['dated', ['s4']]])

  it('asks once for the sessions of the undated tabs and dates the tree', async () => {
    const tree = [folder('f', [tab('a')]), tab('b'), tab('dated', 7)]
    const lookup = vi.fn(async () => ({ s1: T + 5, s2: T }))
    await dateUndatedNodes(tree, sessions, lookup)
    expect(lookup.mock.calls).toEqual([[['s1', 's2', 's3']]])
    expect(datesOf(tree)).toEqual({ f: 1, a: T, b: 2, dated: 7 })
  })

  it('asks for nothing when every node has a date', async () => {
    const lookup = vi.fn(async () => ({}))
    await dateUndatedNodes([tab('a', 5)], sessions, lookup)
    expect(lookup).not.toHaveBeenCalled()
  })

  it.each([
    ['returns null', async () => null],
    ['throws', async () => Promise.reject(new Error('no bridge'))]
  ])('stamps nothing and logs when the lookup %s', async (_name, lookup) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const tree = [folder('f', [tab('a')]), tab('b')]
    await dateUndatedNodes(tree, sessions, lookup)
    expect(datesOf(tree)).toEqual({ f: 0, a: 0, b: 0 })
    expect(logged).toHaveBeenCalledTimes(1)
  })

  it('does not wait forever for a lookup that never answers', async () => {
    vi.useFakeTimers()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const tree = [tab('a')]
    const done = dateUndatedNodes(tree, sessions, () => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(10_000)
    await done
    expect(tree[0].createdAt).toBe(0)
    expect(logged).toHaveBeenCalledTimes(1)
  })
})
