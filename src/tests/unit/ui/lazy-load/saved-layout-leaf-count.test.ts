import { describe, it, expect } from 'vitest'
import { savedLayoutLeafCount } from '@views/lazy-load/lazy-load'
import type { SavedNode } from '@repositories/state.types'

const leaf = (): SavedNode => ({ type: 'leaf' }) as SavedNode
const split = (children: SavedNode[]): SavedNode =>
  ({ type: 'split', dir: 'row', sizes: children.map(() => 1), children }) as SavedNode

describe('savedLayoutLeafCount', () => {
  it('counts a single terminal as one pane', () => {
    expect(savedLayoutLeafCount(leaf())).toBe(1)
  })

  it('counts the panes of a flat split', () => {
    expect(savedLayoutLeafCount(split([leaf(), leaf(), leaf()]))).toBe(3)
  })

  it('counts panes across nested splits', () => {
    const nested = split([leaf(), split([leaf(), split([leaf(), leaf()])])])
    expect(savedLayoutLeafCount(nested)).toBe(4)
  })

  it('counts an empty page as no panes', () => {
    expect(savedLayoutLeafCount({ type: 'leaf', empty: true })).toBe(0)
  })
})
