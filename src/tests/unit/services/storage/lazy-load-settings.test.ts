// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { loadSettings } from '@repositories/settings.service'
import { settings } from '@views/state/state'
import { setBookmarks } from '@models/bookmark'
import { setReminders } from '@models/reminder'
import { setTimeEntries } from '@models/time-entry'
import type { SavedState } from '@repositories/state.types'

const saved = (patch: Partial<SavedState>): SavedState => patch as SavedState

beforeEach(() => {
  setBookmarks([])
  setReminders([])
  setTimeEntries([])
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  settings.lazyLoad = { enabled: true, loadAtStartup: [] }
})

describe('loadSettings: lazyLoad', () => {
  it('reads a valid rule', () => {
    loadSettings(saved({ lazyLoad: { enabled: false, loadAtStartup: ['review', 'none', 'pinned'] } }))
    expect(settings.lazyLoad).toEqual({ enabled: false, loadAtStartup: ['review', 'none', 'pinned'] })
  })

  it('keeps the defaults when the rule is missing', () => {
    loadSettings(saved({}))
    expect(settings.lazyLoad).toEqual({ enabled: true, loadAtStartup: [] })
  })

  it('falls back to the defaults for malformed fields and drops bad entries', () => {
    loadSettings(saved({ lazyLoad: { enabled: 'no', loadAtStartup: 'review' } as unknown as SavedState['lazyLoad'] }))
    expect(settings.lazyLoad).toEqual({ enabled: true, loadAtStartup: [] })

    loadSettings(
      saved({ lazyLoad: { enabled: false, loadAtStartup: ['a', 7, 'a'] } as unknown as SavedState['lazyLoad'] })
    )
    expect(settings.lazyLoad).toEqual({ enabled: false, loadAtStartup: ['a'] })
  })
})
