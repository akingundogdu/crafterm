import { describe, it, expect } from 'vitest'
import {
  DEFAULT_WORK_STATUSES,
  parseWorkStatuses,
  resolveWorkStatuses,
  findWorkStatus,
  toggleCollapsedId,
  workStatusCss
} from '@views/work-status/work-status'

const row = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  title: id.toUpperCase(),
  color: '#112233',
  ...extra
})

describe('default work statuses', () => {
  it('ships the six built-ins in order and keeps the three stored ids', () => {
    expect(DEFAULT_WORK_STATUSES.map((s) => s.id)).toEqual([
      'progress',
      'review',
      'test',
      'now',
      'later',
      'manual-test'
    ])
    expect(DEFAULT_WORK_STATUSES.map((s) => s.title)).toEqual([
      'In progress',
      'Review',
      'Testing',
      'Working on now',
      'Do it later',
      'Needs manual test'
    ])
  })

  it('gives every default a distinct colour', () => {
    expect(new Set(DEFAULT_WORK_STATUSES.map((s) => s.color)).size).toBe(DEFAULT_WORK_STATUSES.length)
  })
})

describe('parseWorkStatuses', () => {
  it('returns null when the saved value is not an array (defaults are kept)', () => {
    expect(parseWorkStatuses(undefined)).toBeNull()
    expect(parseWorkStatuses('progress')).toBeNull()
    expect(parseWorkStatuses({})).toBeNull()
  })

  it('keeps an empty array, since the user may delete every status', () => {
    expect(parseWorkStatuses([])).toEqual([])
  })

  it('keeps valid rows in saved order', () => {
    expect(parseWorkStatuses([row('b'), row('a')])?.map((s) => s.id)).toEqual(['b', 'a'])
  })

  it('drops malformed rows', () => {
    const out = parseWorkStatuses([
      null,
      42,
      row('ok'),
      row('bad id!'),
      row('nocolor', { color: 'red' }),
      row('notitle', { title: '   ' }),
      { id: 'x' }
    ])
    expect(out?.map((s) => s.id)).toEqual(['ok'])
  })

  it('drops duplicate ids and keeps the first occurrence', () => {
    expect(parseWorkStatuses([row('a'), row('a', { title: 'Other' })])).toEqual([
      { id: 'a', title: 'A', color: '#112233' }
    ])
  })

  it('trims titles and caps their length', () => {
    const [status] = parseWorkStatuses([row('a', { title: '  ' + 'x'.repeat(100) })]) ?? []
    expect(status.title).toHaveLength(60)
  })
})

describe('resolveWorkStatuses / findWorkStatus', () => {
  it('uses the built-in defaults when no list is configured', () => {
    expect(resolveWorkStatuses(undefined)).toBe(DEFAULT_WORK_STATUSES)
  })

  it('uses the configured list when one is set', () => {
    const list = [{ id: 'only', title: 'Only', color: '#010203' }]
    expect(resolveWorkStatuses(list)).toBe(list)
  })

  it('finds a status by id, or nothing for an id that is not configured', () => {
    expect(findWorkStatus(DEFAULT_WORK_STATUSES, 'review')?.title).toBe('Review')
    expect(findWorkStatus(DEFAULT_WORK_STATUSES, 'deleted')).toBeUndefined()
  })
})

describe('toggleCollapsedId', () => {
  it('adds an id that is not collapsed yet', () => {
    expect(toggleCollapsedId(['a'], 'b')).toEqual(['a', 'b'])
  })

  it('removes an id that is already collapsed', () => {
    expect(toggleCollapsedId(['a', 'b'], 'a')).toEqual(['b'])
  })

  it('returns a new array and leaves the input alone', () => {
    const input = ['a']
    const out = toggleCollapsedId(input, 'b')
    expect(out).not.toBe(input)
    expect(input).toEqual(['a'])
  })
})

describe('workStatusCss', () => {
  it('emits the row tint, pill and legacy pill rules for every status, in its colour', () => {
    const css = workStatusCss([{ id: 'now', title: 'Now', color: '#3b82f6' }])
    expect(css).toContain('.crtree-work-status-now')
    expect(css).toContain('.crtree-status-work-status-now')
    expect(css).toContain('.claude-status.claude-work-status-now')
    expect(css).toContain('#3b82f6')
  })

  it('skips statuses whose id or colour is not safe to put into a stylesheet', () => {
    const css = workStatusCss([
      { id: 'ok', title: 'Ok', color: '#ff0000' },
      { id: 'bad}', title: 'Bad', color: '#ff0000' },
      { id: 'red', title: 'Red', color: 'red' }
    ])
    expect(css).toContain('.crtree-work-status-ok')
    expect(css).not.toContain('bad')
    expect(css).not.toContain('crtree-work-status-red')
  })
})
