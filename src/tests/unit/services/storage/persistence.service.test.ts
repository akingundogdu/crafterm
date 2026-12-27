// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { persistence, serializeLayout, recordCommand } from '@repositories/persistence.service'
import { settings, state, notifications, commandHistory, docs, panes, poppedOut } from '@views/state/state'
import { bookmarks, setBookmarks } from '@models/bookmark'
import { pmTicketAttempts, setPmTicketAttempts } from '@models/pm-ticket-attempt'
import { makeFolder } from '@views/tree/tree'
import type { LayoutNode, Pane, TabNode, WorktreeNode } from '@views/types/types'
import type { SavedNode } from '@repositories/state.types'

// persistence.service owns the renderer's serialize pipeline + debounced save.
// We capture writes by mocking the generic bridge `send` that storeService.save
// targets (window.crafterm.send('store:save', data)) and assert the serialized
// payload + debounce.

let saveState: ReturnType<typeof vi.fn>
beforeEach(() => {
  saveState = vi.fn()
  ;(window as unknown as { crafterm: { send: ReturnType<typeof vi.fn> } }).crafterm = {
    send: saveState
  } as never
  state.tree = []
  setBookmarks([])
  notifications.length = 0
  commandHistory.length = 0
  docs.clear()
})
afterEach(() => vi.useRealTimers())

describe('serialize / persist', () => {
  it('flush() serializes the live state into a SavedState and writes it', () => {
    setBookmarks([{ id: 'b1', type: 'link', title: 'T', content: 'c', tags: [], createdAt: 1 }])
    persistence.flush()
    expect(saveState).toHaveBeenCalledTimes(1)
    expect(saveState.mock.calls[0][0]).toBe('store:save') // channel
    const payload = saveState.mock.calls[0][1] // data is the send payload
    expect(payload.schemaVersion).toBe(4)
    expect(payload.tree).toEqual([])
    expect(payload.bookmarks).toEqual(bookmarks)
  })

  it('keeps the mark of a Slack folder, and gives none to other folders', () => {
    state.tree = [{ ...makeFolder('f1', 'Bot'), slackProjectId: 'p1' }, makeFolder('f2', 'Slack')]
    persistence.flush()
    const [marked, other] = saveState.mock.calls[0][1].tree
    expect(marked).toMatchObject({ kind: 'folder', name: 'Bot', slackProjectId: 'p1' })
    expect(other).not.toHaveProperty('slackProjectId')
  })

  it('keeps the project of a worktree in a Slack folder', () => {
    const worktree: WorktreeNode = {
      kind: 'worktree', id: 'w1', name: 'x', color: null, collapsed: false, pinned: false, children: [], branch: 'x', worktreePath: '/w/x'
    }
    state.tree = [{ ...worktree, slackProjectId: 'p1' }, worktree]
    persistence.flush()
    const [marked, other] = saveState.mock.calls[0][1].tree
    expect(marked).toMatchObject({ kind: 'worktree', slackProjectId: 'p1' })
    expect(other).not.toHaveProperty('slackProjectId')
  })

  it('keeps the unfinished PM ticket attempts', () => {
    setPmTicketAttempts([
      { id: 'ALP', ref: 'task-1', firstTryAt: '2026-01-02T03:04:05.000Z', text: 'my work', created: null }
    ])
    persistence.flush()
    expect(saveState.mock.calls[0][1].pmTicketAttempts).toEqual(pmTicketAttempts)
    expect(pmTicketAttempts).toHaveLength(1)
    setPmTicketAttempts([])
  })

  it('serializeLayout maps a leaf with no live pane to a bare leaf, and recurses splits', () => {
    expect(serializeLayout({ type: 'leaf', paneId: 'x' } as LayoutNode)).toEqual({ type: 'leaf' })
    const split = serializeLayout({
      type: 'split',
      dir: 'row',
      sizes: [0.5, 0.5],
      children: [
        { type: 'leaf', paneId: 'a' },
        { type: 'leaf', paneId: 'b' }
      ]
    } as LayoutNode)
    expect(split.type).toBe('split')
    expect((split as { children: unknown[] }).children).toHaveLength(2)
  })

  it('serializeLayout persists a doc pane leaf with its path + absolute flag', () => {
    docs.set('d1', {
      id: 'd1',
      el: document.createElement('div'),
      relPath: '/repo/docs/plans/branch-plan.md',
      absolute: true
    })
    expect(serializeLayout({ type: 'leaf', paneId: 'd1' } as LayoutNode)).toEqual({
      type: 'leaf',
      docPane: { path: '/repo/docs/plans/branch-plan.md', absolute: true }
    })
  })

  describe('popped-out panes', () => {
    const bounds = { x: 100, y: 120, width: 720, height: 480 }
    const leafOf = (id: string): Record<string, unknown> =>
      serializeLayout({ type: 'leaf', paneId: id } as LayoutNode) as Record<string, unknown>

    afterEach(() => {
      panes.delete('p1')
      poppedOut.clear()
    })

    it('saves a popped-out pane with its pop-out window bounds', () => {
      panes.set('p1', { id: 'p1', stableId: 's1', popoutBounds: bounds } as unknown as Pane)
      poppedOut.add('p1')
      expect(leafOf('p1').popout).toEqual({ bounds })
    })

    it('saves a popped-out pane whose bounds are not reported yet without bounds', () => {
      panes.set('p1', { id: 'p1', stableId: 's1' } as unknown as Pane)
      poppedOut.add('p1')
      expect(leafOf('p1').popout).toEqual({})
    })

    it('does not mark a docked pane as popped out, even with remembered bounds', () => {
      panes.set('p1', { id: 'p1', stableId: 's1', popoutBounds: bounds } as unknown as Pane)
      expect(leafOf('p1')).not.toHaveProperty('popout')
    })
  })
})

describe('debounced save()', () => {
  it('coalesces a burst into a single write after the debounce window', () => {
    vi.useFakeTimers()
    persistence.save()
    persistence.save()
    persistence.save()
    expect(saveState).not.toHaveBeenCalled() // nothing written synchronously
    vi.advanceTimersByTime(300)
    expect(saveState).toHaveBeenCalledTimes(1) // one coalesced write
  })

  it('flush() cancels a pending debounced save (no double write)', () => {
    vi.useFakeTimers()
    persistence.save()
    persistence.flush()
    expect(saveState).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(300)
    expect(saveState).toHaveBeenCalledTimes(1) // the scheduled one was cancelled
  })
})

describe('save status feed', () => {
  it('save() marks pending and notifies subscribers; persist clears it', () => {
    vi.useFakeTimers()
    const seen: boolean[] = []
    const unsub = persistence.subscribe(() => seen.push(persistence.status.pending))
    persistence.save()
    expect(persistence.status.pending).toBe(true)
    expect(seen).toContain(true)
    vi.advanceTimersByTime(300)
    expect(persistence.status.pending).toBe(false)
    expect(persistence.status.lastSavedAt).toBeGreaterThan(0)
    unsub()
  })
})

describe('recordCommand', () => {
  it('appends, skips immediate repeats, and ignores empty/oversized input', () => {
    recordCommand('ls')
    recordCommand('ls') // immediate repeat -> skipped
    recordCommand('  ') // empty -> ignored
    recordCommand('x'.repeat(501)) // too long -> ignored
    recordCommand('git status')
    expect(commandHistory).toEqual(['ls', 'git status'])
  })
})

describe('pinned sidebar rows', () => {
  it('saves pinnedAt on a pinned tab and omits it on an unpinned one', () => {
    state.tree = [
      {
        kind: 'tab',
        id: 't1',
        title: 'a',
        titleLocked: false,
        color: null,
        pinned: true,
        pinnedAt: 123,
        pages: [{ id: 'pg1', title: 'Page 1', root: { type: 'leaf', paneId: 'p1' } }],
        activePageId: 'pg1'
      },
      {
        kind: 'tab',
        id: 't2',
        title: 'b',
        titleLocked: false,
        color: null,
        pinned: false,
        pages: [{ id: 'pg2', title: 'Page 1', root: { type: 'leaf', paneId: 'p2' } }],
        activePageId: 'pg2'
      }
    ]
    persistence.flush()
    const saved = saveState.mock.calls[0][1].tree
    expect(saved[0].pinnedAt).toBe(123)
    expect(saved[1]).not.toHaveProperty('pinnedAt')
  })
})

describe('tab pages', () => {
  const tabWith = (pages: TabNode['pages'], activePageId: string): TabNode => ({
    kind: 'tab',
    id: 't1',
    title: 'a',
    titleLocked: false,
    color: null,
    pinned: false,
    pages,
    activePageId
  })
  const splitDormant: SavedNode = {
    type: 'split',
    dir: 'row',
    sizes: [1, 1],
    children: [
      { type: 'leaf', stableId: 's1' },
      { type: 'leaf', stableId: 's2' }
    ]
  }

  it('saves a single default page as a plain root, without a pages list', () => {
    state.tree = [tabWith([{ id: 'pg1', title: 'Page 1', root: { type: 'leaf', paneId: 'p1' } }], 'pg1')]
    persistence.flush()
    const saved = saveState.mock.calls[0][1].tree[0]
    expect(saved.root).toEqual({ type: 'leaf' })
    expect(saved).not.toHaveProperty('pages')
    expect(saved).not.toHaveProperty('activePage')
  })

  it('saves every page with its title, the first page as root, and the active index', () => {
    state.tree = [
      tabWith(
        [
          { id: 'pg1', title: 'Page 1', root: { type: 'leaf', paneId: 'p1' } },
          { id: 'pg2', title: 'Build', root: { type: 'leaf', paneId: '' }, unloaded: true, dormantRoot: splitDormant }
        ],
        'pg2'
      )
    ]
    persistence.flush()
    const saved = saveState.mock.calls[0][1].tree[0]
    expect(saved.root).toEqual({ type: 'leaf' })
    expect(saved.pages).toEqual([
      { title: 'Page 1', root: { type: 'leaf' } },
      { title: 'Build', root: splitDormant }
    ])
    expect(saved.activePage).toBe(1)
  })

  it('saves an empty page as an empty leaf, so restore opens no terminal there', () => {
    state.tree = [
      tabWith(
        [
          { id: 'pg1', title: 'Page 1', root: { type: 'leaf', paneId: 'p1' } },
          { id: 'pg2', title: 'Page 2', root: { type: 'leaf', paneId: '' } }
        ],
        'pg2'
      )
    ]
    persistence.flush()
    const saved = saveState.mock.calls[0][1].tree[0]
    expect(saved.pages[1]).toEqual({ title: 'Page 2', root: { type: 'leaf', empty: true } })
  })

  it('keeps the Claude session an empty page can resume', () => {
    state.tree = [
      tabWith(
        [
          { id: 'pg1', title: 'Page 1', root: { type: 'leaf', paneId: 'p1' } },
          {
            id: 'pg2',
            title: 'Page 2',
            root: { type: 'leaf', paneId: '' },
            resumeClaudeSessionId: 'sess-9',
            resumeCwd: '/repo'
          }
        ],
        'pg2'
      )
    ]
    persistence.flush()
    const saved = saveState.mock.calls[0][1].tree[0]
    expect(saved.pages[1].root).toEqual({ type: 'leaf', empty: true, claudeSessionId: 'sess-9', cwd: '/repo' })
  })

  it('keeps a renamed single page by writing the pages list', () => {
    state.tree = [tabWith([{ id: 'pg1', title: 'Main', root: { type: 'leaf', paneId: 'p1' } }], 'pg1')]
    persistence.flush()
    const saved = saveState.mock.calls[0][1].tree[0]
    expect(saved.pages).toEqual([{ title: 'Main', root: { type: 'leaf' } }])
    expect(saved.activePage).toBe(0)
  })

  it('saves an archived tab with every page dormant layout', () => {
    state.tree = [
      {
        ...tabWith(
          [
            { id: 'pg1', title: 'Page 1', root: { type: 'leaf', paneId: '' }, dormantRoot: splitDormant },
            { id: 'pg2', title: 'Page 2', root: { type: 'leaf', paneId: '' }, dormantRoot: { type: 'leaf', stableId: 's3' } }
          ],
          'pg1'
        ),
        status: 'archived'
      }
    ]
    persistence.flush()
    const saved = saveState.mock.calls[0][1].tree[0]
    expect(saved.status).toBe('archived')
    expect(saved.root).toEqual(splitDormant)
    expect(saved.pages.map((p: { root: SavedNode }) => p.root)).toEqual([splitDormant, { type: 'leaf', stableId: 's3' }])
  })
})
