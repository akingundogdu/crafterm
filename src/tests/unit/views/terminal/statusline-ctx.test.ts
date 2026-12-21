import { describe, it, expect } from 'vitest'
import type { StatuslineSnapshot } from '@services/statusline/statusline.types'
import {
  ctxTone,
  paneCtxLines,
  tabCtxSummary,
  CTX_STALE_MS,
  type ClaudePaneRef
} from '@views/terminal/statusline-ctx'

function snap(overrides: Partial<StatuslineSnapshot> = {}): StatuslineSnapshot {
  return {
    model: null,
    effort: null,
    contextPercent: null,
    cwd: null,
    repo: null,
    pr: null,
    thinking: null,
    cacheWarm: null,
    cacheHitRatio: null,
    updatedAt: 1,
    ...overrides
  }
}

const refA: ClaudePaneRef = { stableId: 'a', title: 'Claude A', branch: 'feature/x' }
const refB: ClaudePaneRef = { stableId: 'b', title: 'Claude B', branch: null }

describe('ctxTone', () => {
  it('uses ok below 50, warn from 50 to 79, high from 80', () => {
    expect(ctxTone(0)).toBe('ok')
    expect(ctxTone(49)).toBe('ok')
    expect(ctxTone(50)).toBe('warn')
    expect(ctxTone(79)).toBe('warn')
    expect(ctxTone(80)).toBe('high')
    expect(ctxTone(100)).toBe('high')
  })
})

describe('tabCtxSummary', () => {
  it('shows the highest context reading among the Claude panes', () => {
    const snapshots = new Map([
      ['a', snap({ contextPercent: 50 })],
      ['b', snap({ contextPercent: 85 })]
    ])
    const summary = tabCtxSummary([refA, refB], false, snapshots)
    expect(summary?.percent).toBe(85)
    expect(summary?.tone).toBe('high')
    expect(summary?.dim).toBe(false)
  })

  it('marks the summary dim when the tab is unloaded', () => {
    const snapshots = new Map([['a', snap({ contextPercent: 30 })]])
    expect(tabCtxSummary([refA], true, snapshots)?.dim).toBe(true)
  })

  it('dims a reading older than the stale limit, keeps a recent one bright', () => {
    const now = 10 * CTX_STALE_MS
    const old = new Map([['a', snap({ contextPercent: 92, updatedAt: now - CTX_STALE_MS - 1 })]])
    const recent = new Map([['a', snap({ contextPercent: 92, updatedAt: now - 1000 })]])
    expect(tabCtxSummary([refA], false, old, now)?.dim).toBe(true)
    expect(tabCtxSummary([refA], false, recent, now)?.dim).toBe(false)
  })

  it('returns null when no Claude pane has a context reading', () => {
    expect(tabCtxSummary([refA, refB], false, new Map())).toBeNull()
    const noPercent = new Map([['a', snap({ model: 'Opus' })]])
    expect(tabCtxSummary([refA], false, noPercent)).toBeNull()
  })

  it('lists every Claude pane in the tooltip and skips null fields', () => {
    const snapshots = new Map([
      [
        'a',
        snap({
          model: 'Opus 4.7',
          effort: 'high',
          contextPercent: 22,
          pr: { number: 9, kind: null, reviewState: 'approved' },
          thinking: null,
          cacheWarm: true,
          cacheHitRatio: 0.5
        })
      ],
      ['b', snap({ model: null, effort: null, contextPercent: 10 })]
    ])
    const title = tabCtxSummary([refA, refB], false, snapshots)?.title ?? ''
    expect(title).toContain('Claude A')
    expect(title).toContain('Claude B')
    expect(title).toContain('Opus 4.7 · high')
    expect(title).toContain('Context 22%')
    expect(title).toContain('Branch: feature/x')
    expect(title).toContain('PR #9 (approved)')
    expect(title).toContain('Cache warm, hit 50%')
    expect(title).not.toContain('Thinking')
    expect(title).not.toContain('Repo:')
    expect(title).not.toContain('null')
  })
})

describe('paneCtxLines', () => {
  it('shows only the title and branch when there is no snapshot', () => {
    expect(paneCtxLines(refA, undefined)).toEqual(['Claude A', 'Branch: feature/x'])
  })
})
