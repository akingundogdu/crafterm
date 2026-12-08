import { describe, it, expect, vi } from 'vitest'
import { DEFAULT_WORK_STATUSES, changeStatusChildren } from '@views/work-status/work-status'

const TWO = DEFAULT_WORK_STATUSES.slice(0, 2) // In progress (progress), Review (review)

describe('changeStatusChildren', () => {
  it('lists every configured status in order, ticking the current one', () => {
    const labels = changeStatusChildren(TWO, 'review', () => {}, () => {}).map((c) => c.label)
    expect(labels).toEqual(['In progress', '✓ Review', 'Clear status'])
  })

  it('passes the chosen status id to the pick callback', () => {
    const onPick = vi.fn()
    const children = changeStatusChildren(TWO, undefined, onPick, () => {})
    children[1].run?.()
    expect(onPick).toHaveBeenCalledWith('review')
  })

  it('adds Clear status last only when the tab has a hand-set status', () => {
    const onClear = vi.fn()
    const none = changeStatusChildren(TWO, undefined, () => {}, onClear)
    expect(none.map((c) => c.label)).toEqual(['In progress', 'Review'])

    const set = changeStatusChildren(TWO, 'progress', () => {}, onClear)
    const clear = set[set.length - 1]
    expect(clear.label).toBe('Clear status')
    clear.run?.()
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('ticks nothing when the saved status id is no longer configured', () => {
    const labels = changeStatusChildren(TWO, 'gone', () => {}, () => {}).map((c) => c.label)
    expect(labels).toEqual(['In progress', 'Review', 'Clear status'])
  })

  it('offers only Clear status when no statuses are configured', () => {
    const labels = changeStatusChildren([], 'review', () => {}, () => {}).map((c) => c.label)
    expect(labels).toEqual(['Clear status'])
  })
})
