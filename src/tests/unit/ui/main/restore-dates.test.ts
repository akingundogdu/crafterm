// @vitest-environment happy-dom
import { readFileSync } from 'fs'
import { describe, it, expect, vi, beforeAll } from 'vitest'
import type { SavedSidebarNode, SavedState } from '@repositories/state.types'
import type { SidebarNode } from '@views/types/types'

const shared = { color: null, collapsed: false, pinned: false, children: [] }
const page = { type: 'leaf' as const, paneId: '' }

// One node of every kind.
const nodes = (dates: { createdAt: number; orderAt?: number }): SidebarNode[] => [
  { kind: 'tab', id: 't', title: 't', titleLocked: false, color: null, pinned: false, pages: [{ id: 'pg', title: 'Page 1', root: page }], activePageId: 'pg', ...dates },
  { kind: 'folder', id: 'f', name: 'f', ...shared, ...dates },
  { kind: 'project', id: 'p', name: 'p', path: '/p', ...shared, ...dates },
  { kind: 'worktree', id: 'w', name: 'w', branch: 'w', worktreePath: '/w', ...shared, ...dates }
]

describe('dates of sidebar nodes on disk', () => {
  let restore: typeof import('@views/main/main.store').buildSidebar
  let save: (tree: SidebarNode[]) => SavedSidebarNode[]

  beforeAll(async () => {
    // Modules of the window look up its elements while they load.
    document.body.innerHTML = readFileSync('src/views/index.html', 'utf8').replace(/[^]*<body[^>]*>|<script[^]*?<\/script>|<\/body>[^]*/g, '')
    restore = (await import('@views/main/main.store')).buildSidebar
    const { persistence } = await import('@repositories/persistence.service')
    const { storeService } = await import('@services')
    const { state } = await import('@views/state/state')
    const saved = vi.spyOn(storeService, 'save').mockImplementation(() => {})
    save = (tree) => {
      state.tree = tree
      persistence.flush()
      const data: SavedState = saved.mock.calls[saved.mock.calls.length - 1][0]
      return JSON.parse(JSON.stringify(data.tree))
    }
  }, 60_000)

  const datesOf = (tree: SidebarNode[]) => tree.map((n) => [n.kind, n.createdAt, n.orderAt])

  it('survive a restart for all four kinds', async () => {
    const tree = await restore(save(nodes({ createdAt: 1000, orderAt: 12.5 })), [])
    expect(datesOf(tree)).toEqual(['tab', 'folder', 'project', 'worktree'].map((kind) => [kind, 1000, 12.5]))
  })

  it('keep a dragged position of 0', async () => {
    const saved = save(nodes({ createdAt: 1000, orderAt: 0 }))
    expect(datesOf(await restore(saved, [])).map((d) => d[2])).toEqual([0, 0, 0, 0])
  })

  it('are not written while unknown', async () => {
    const saved = save(nodes({ createdAt: 0 }))
    for (const node of saved) {
      expect(node).not.toHaveProperty('createdAt')
      expect(node).not.toHaveProperty('orderAt')
    }
    expect(datesOf(await restore(saved, [])).map((d) => d[1])).toEqual([0, 0, 0, 0])
  })

  it('are ignored when they are not finite numbers', async () => {
    const saved = save(nodes({ createdAt: 1000 })).map((n) => ({ ...n, createdAt: 'x', orderAt: null }))
    const tree = await restore(saved as unknown as SavedSidebarNode[], [])
    expect(datesOf(tree).map((d) => d.slice(1))).toEqual([[0, undefined], [0, undefined], [0, undefined], [0, undefined]])
  })

  it('hands out the session ids of each restored tab under its new id, archived and nested ones too', async () => {
    const [tab, folder] = save(nodes({ createdAt: 0 }))
    const leafTab = { ...tab, status: 'archived', root: { type: 'leaf', stableId: 's1', claudeSessionId: 'c1' } }
    const sessionIds = new Map<string, string[]>()
    const tree = await restore([{ ...folder, children: [leafTab] }] as unknown as SavedSidebarNode[], [], sessionIds)
    const restored = tree[0].kind === 'folder' ? tree[0].children[0] : null
    expect([...sessionIds]).toEqual([[restored?.id, ['c1', 's1']]])
  })
})
