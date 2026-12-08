import { describe, it, expect } from 'vitest'
import { parseStatusline } from '@services/statusline/statusline.utils'

describe('parseStatusline', () => {
  it('reads every field of a full statusline object', () => {
    const raw = {
      model: { id: 'claude-opus', display_name: 'Opus 4.7' },
      effort: { level: 'high' },
      context_window: { used_percentage: 22 },
      cwd: '/work/app',
      workspace: { current_dir: '/work/app/src', repo: { owner: 'acme', name: 'app' } },
      pr: { number: 42, kind: 'draft', review_state: 'approved' },
      thinking: { enabled: true },
      prompt_cache: { warm: true, hit_ratio: 0.8 }
    }
    expect(parseStatusline(raw, 1000)).toEqual({
      model: 'Opus 4.7',
      effort: 'high',
      contextPercent: 22,
      cwd: '/work/app',
      repo: 'acme/app',
      pr: { number: 42, kind: 'draft', reviewState: 'approved' },
      thinking: true,
      cacheWarm: true,
      cacheHitRatio: 0.8,
      updatedAt: 1000
    })
  })

  it('leaves missing fields as null', () => {
    const snap = parseStatusline({ model: { display_name: 'Sonnet' } }, 5)
    expect(snap).toEqual({
      model: 'Sonnet',
      effort: null,
      contextPercent: null,
      cwd: null,
      repo: null,
      pr: null,
      thinking: null,
      cacheWarm: null,
      cacheHitRatio: null,
      updatedAt: 5
    })
  })

  it('uses workspace.current_dir when cwd is absent', () => {
    expect(parseStatusline({ workspace: { current_dir: '/x' } }, 0)?.cwd).toBe('/x')
  })

  it('drops fields of the wrong type without failing the rest', () => {
    const snap = parseStatusline(
      {
        model: { display_name: 42 },
        context_window: { used_percentage: '22' },
        pr: { number: '7', kind: 'draft' },
        thinking: { enabled: 'yes' },
        prompt_cache: { warm: 1, hit_ratio: 'high' },
        workspace: { repo: { owner: 'acme' } },
        effort: { level: 'max' }
      },
      1
    )
    expect(snap?.model).toBeNull()
    expect(snap?.contextPercent).toBeNull()
    expect(snap?.pr).toBeNull()
    expect(snap?.thinking).toBeNull()
    expect(snap?.cacheWarm).toBeNull()
    expect(snap?.cacheHitRatio).toBeNull()
    expect(snap?.repo).toBeNull()
    expect(snap?.effort).toBe('max')
  })

  it('rounds and clamps the context percentage', () => {
    expect(parseStatusline({ context_window: { used_percentage: 22.6 } }, 0)?.contextPercent).toBe(23)
    expect(parseStatusline({ context_window: { used_percentage: 150 } }, 0)?.contextPercent).toBe(100)
    expect(parseStatusline({ context_window: { used_percentage: -3 } }, 0)?.contextPercent).toBe(0)
  })

  it('returns null for input that is not a JSON object', () => {
    expect(parseStatusline(null, 0)).toBeNull()
    expect(parseStatusline('garbage', 0)).toBeNull()
    expect(parseStatusline([1, 2], 0)).toBeNull()
    expect(parseStatusline(42, 0)).toBeNull()
  })
})
