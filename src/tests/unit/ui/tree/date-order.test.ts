import { describe, it, expect, vi, afterEach } from 'vitest'
import { byDate, dropPosition, flattenNodes, nextCreatedAt, orderKey, ORDER_STEP, savedDate } from '@views/tree/date-order'
import { makeFolder, makeProject } from '@views/tree/tree'

interface Item {
  id: string
  createdAt: number
  orderAt?: number
}
const item = (id: string, createdAt: number, orderAt?: number): Item => ({
  id,
  createdAt,
  ...(orderAt !== undefined ? { orderAt } : {})
})
const ids = (items: Item[]): string[] => byDate(items).map((i) => i.id)

// A real epoch time, where a number has few steps left below one millisecond.
const T = 1_798_000_000_000

// Drops `dragged` beside the target the way moveNode does and returns the new order.
function drop(items: Item[], draggedId: string, targetId: string, mode: 'before' | 'after'): string[] {
  const find = (id: string): Item => items.find((i) => i.id === id) as Item
  const dragged = find(draggedId)
  const position = dropPosition(items.filter((i) => i !== dragged), find(targetId), mode)
  if (position) {
    dragged.orderAt = position.orderAt
    for (const s of position.shifted) s.node.orderAt = s.orderAt
  }
  return ids(items)
}

describe('order by date', () => {
  it('uses the creation date, and a dragged position over it, also when that is 0', () => {
    expect(orderKey(item('a', 5))).toBe(5)
    expect(orderKey(item('a', 5, 9))).toBe(9)
    expect(orderKey(item('a', 5, 0))).toBe(0)
  })

  it('returns a sorted copy, oldest first, and leaves the list as it is', () => {
    const list = [item('c', 30), item('a', 10), item('moved', 1, 20)]
    expect(ids(list)).toEqual(['a', 'moved', 'c'])
    expect(list.map((i) => i.id)).toEqual(['c', 'a', 'moved'])
  })

  it('keeps the list order of equal dates', () => {
    expect(ids([item('b', 1), item('a', 1), item('c', 1)])).toEqual(['b', 'a', 'c'])
  })

  it('accepts only finite numbers from disk', () => {
    expect(savedDate(12.5)).toBe(12.5)
    expect(savedDate(0)).toBe(0)
    for (const bad of ['12', NaN, Infinity, null, undefined, {}]) expect(savedDate(bad)).toBeUndefined()
  })
})

describe('creation dates of new nodes', () => {
  afterEach(() => vi.useRealTimers())

  it('are strictly increasing within one millisecond, and follow the clock again after it', () => {
    vi.useFakeTimers()
    vi.setSystemTime(T)
    const first = nextCreatedAt()
    expect([nextCreatedAt(), nextCreatedAt()]).toEqual([first + 1, first + 2])
    vi.setSystemTime(first + 5000)
    expect(nextCreatedAt()).toBe(first + 5000)
  })

  it('are set by the folder and project factories', () => {
    const folder = makeFolder('f', 'F')
    const project = makeProject('p', 'P', '/p')
    expect(folder.createdAt).toBeGreaterThan(0)
    expect(project.createdAt).toBeGreaterThan(folder.createdAt)
  })
})

describe('position of a dropped node', () => {
  const abc = (): Item[] => [item('a', 10), item('b', 20), item('c', 30), item('x', 99)]

  it('is halfway to the neighbour before or after the target', () => {
    const [a, b, c] = abc()
    expect(dropPosition([a, b, c], b, 'before')).toEqual({ orderAt: 15, shifted: [] })
    expect(dropPosition([c, a, b], b, 'after')).toEqual({ orderAt: 25, shifted: [] })
  })

  it('is one below the first and one above the last', () => {
    const [a, b] = abc()
    expect(dropPosition([a, b], a, 'before')).toEqual({ orderAt: 9, shifted: [] })
    expect(dropPosition([a, b], b, 'after')).toEqual({ orderAt: 21, shifted: [] })
  })

  it('places the node beside the target, also when it was the neighbour already', () => {
    expect(drop(abc(), 'x', 'b', 'before')).toEqual(['a', 'x', 'b', 'c'])
    expect(drop(abc(), 'x', 'b', 'after')).toEqual(['a', 'b', 'x', 'c'])
    expect(drop(abc(), 'b', 'c', 'before')).toEqual(['a', 'b', 'c', 'x'])
    expect(drop(abc(), 'c', 'b', 'before')).toEqual(['a', 'c', 'b', 'x'])
  })

  it('makes room when many nodes are dropped into the same small gap', () => {
    const items = [item('a', T), item('b', T + ORDER_STEP), item('c', T + 2 * ORDER_STEP), item('d', T + 5)]
    const expected = ['a', 'b', 'c', 'd']
    for (let i = 0; i < 30; i++) {
      items.push(item('n' + i, T + 100 + i))
      drop(items, 'n' + i, 'b', 'before')
      expected.splice(expected.indexOf('b'), 0, 'n' + i)
      expect(ids(items)).toEqual(expected)
    }
    expect(new Set(items.map(orderKey)).size).toBe(items.length)
  })

  it('separates the target from a node with the same date', () => {
    const twins = (): Item[] => [item('a', T), item('b', T), item('x', T + 9)]
    expect(drop(twins(), 'x', 'b', 'before')).toEqual(['a', 'x', 'b'])
    expect(drop(twins(), 'x', 'a', 'after')).toEqual(['a', 'x', 'b'])
  })

  it('is none beside a node that has no date yet', () => {
    const undated = item('u', 0)
    expect(dropPosition([undated, item('a', 10)], undated, 'after')).toBeNull()
  })
})

describe('flattenNodes', () => {
  it('lists parents before their children', () => {
    const outer = makeFolder('outer', 'o')
    const inner = makeFolder('inner', 'i')
    outer.children.push(inner)
    expect(flattenNodes([outer, makeFolder('last', 'l')]).map((n) => n.id)).toEqual(['outer', 'inner', 'last'])
  })
})
