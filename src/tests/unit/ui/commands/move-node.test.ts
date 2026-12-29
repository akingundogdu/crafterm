// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { FolderNode, SidebarNode, TabNode } from '@views/types/types'

vi.mock('@services', () => ({
  terminalService: {},
  gitService: {},
  storeService: { save: () => {} },
  fsService: {},
  paneService: {}
}))
vi.mock('@views/pane/pane', () => ({ paneStatus: () => 'idle', isPlanOwnedByPane: () => false }))
vi.mock('@views/components/worktree-progress/worktree-progress', () => ({ showWorktreeProgress: () => {} }))
vi.mock('@views/screens/ios-worktree/ios-worktree', () => ({ iosWorktreeEnvFor: async () => null }))
vi.mock('@services/worktrees', () => ({}))
vi.mock('@services/bgproc', () => ({}))
vi.mock('@views/session-command/send-session-command', () => ({ sendSessionCommand: () => {} }))
vi.mock('@views/screens/content/content.store', () => ({ setSideBySide: () => {}, exitSideBySide: () => {} }))
vi.mock('@views/screens/db-pane/db-pane', () => ({}))
vi.mock('@views/screens/diff-pane/diff-pane', () => ({}))
vi.mock('@views/screens/file-pane/file-pane', () => ({}))
vi.mock('@views/screens/code-pane/code-pane', () => ({}))
vi.mock('@views/screens/pickers/project/project', () => ({}))
vi.mock('@views/screens/pickers/update/update', () => ({}))
vi.mock('@views/screens/pickers/command/command', () => ({}))
vi.mock('@views/screens/pickers/ssh/ssh', () => ({}))
vi.mock('@views/screens/pickers/claude/claude', () => ({}))
vi.mock('@views/screens/pickers/plans/plans', () => ({}))
vi.mock('@views/screens/pickers/worktree/worktree', () => ({}))
vi.mock('@views/screens/pickers/processes/processes', () => ({}))
vi.mock('@views/screens/improve-crafterm/improve-crafterm.store', () => ({}))
vi.mock('@views/screens/daily-plan/daily-plan.entry', () => ({}))

const { state, settings } = await import('@views/state/state')
const { moveNode } = await import('@views/commands/commands')
const { buildSections } = await import('@views/screens/sidebar/components/sections-builder')
const { byDate } = await import('@views/tree/date-order')
const { findById } = await import('@views/tree/tree')

const tab = (id: string, createdAt: number, marked?: string): TabNode => ({
  kind: 'tab',
  id,
  title: id,
  titleLocked: false,
  color: null,
  pinned: false,
  createdAt,
  pages: [{ id: id + '-pg', title: 'Page 1', root: { type: 'leaf', paneId: 'p-' + id } }],
  activePageId: id + '-pg',
  ...(marked ? { markedStatus: marked } : {})
})
const folder = (id: string, createdAt: number, children: SidebarNode[]): FolderNode => ({
  kind: 'folder',
  id,
  name: id,
  color: null,
  collapsed: true,
  pinned: false,
  createdAt,
  children
})
const childIds = (id: string): string[] => {
  const node = findById(state.tree, id)?.node
  return node?.kind === 'folder' ? byDate(node.children).map((n) => n.id) : []
}
const nodeOf = (id: string): SidebarNode => findById(state.tree, id)?.node as SidebarNode
const section = (key: string): string[] =>
  buildSections(() => true).find((s) => s.key === key)?.nodes.map((n) => n.id) ?? []

describe('moveNode order', () => {
  beforeEach(() => {
    settings.workStatuses = [{ id: 'now', title: 'Now', color: '#3b82f6' }]
    state.tree = [
      folder('f1', 1000, [tab('a', 1010), tab('b', 1020), tab('c', 1030)]),
      folder('f2', 1015, [tab('d', 1025), tab('e', 1040)]),
      tab('free', 1050)
    ]
  })

  it('keeps a tab dropped before or after another one there, inside a folder', () => {
    moveNode('c', 'a', 'before')
    expect(childIds('f1')).toEqual(['c', 'a', 'b'])
    moveNode('c', 'a', 'after')
    expect(childIds('f1')).toEqual(['a', 'c', 'b'])
    expect(nodeOf('c').createdAt).toBe(1030)
  })

  it('moves a tab into the folder of the target, beside it', () => {
    moveNode('free', 'd', 'before')
    expect(childIds('f2')).toEqual(['free', 'd', 'e'])
    expect(state.tree.map((n) => n.id)).toEqual(['f1', 'f2'])
  })

  it('reorders containers', () => {
    moveNode('f2', 'f1', 'before')
    expect(byDate(state.tree).map((n) => n.id)).toEqual(['f2', 'f1', 'free'])
  })

  it('lands beside the target in a status section with tabs of different folders', () => {
    state.tree = [
      folder('f1', 1000, [tab('a', 1010, 'now'), tab('c', 1030, 'now')]),
      folder('f2', 1015, [tab('b', 1020, 'now'), tab('d', 1040, 'now')])
    ]
    expect(section('now')).toEqual(['a', 'b', 'c', 'd'])
    moveNode('d', 'a', 'after')
    expect(section('now')).toEqual(['a', 'd', 'b', 'c'])
    moveNode('a', 'c', 'before')
    expect(section('now')).toEqual(['d', 'b', 'a', 'c'])
  })

  it('goes back to its date when dropped into a container or on empty space', () => {
    moveNode('b', 'e', 'after')
    expect(childIds('f2')).toEqual(['d', 'e', 'b'])
    moveNode('b', 'f1', 'into')
    expect(nodeOf('b')).not.toHaveProperty('orderAt')
    expect(childIds('f1')).toEqual(['a', 'b', 'c'])
    expect(nodeOf('f1')).toMatchObject({ collapsed: false })

    moveNode('a', 'free', 'after')
    moveNode('a', null, 'into')
    expect(nodeOf('a')).not.toHaveProperty('orderAt')
    expect(byDate(state.tree).map((n) => n.id)).toEqual(['f1', 'a', 'f2', 'free'])
  })

  it('changes nothing when a container is dropped into itself', () => {
    moveNode('f1', 'a', 'before')
    expect(state.tree.map((n) => n.id)).toEqual(['f1', 'f2', 'free'])
    expect(nodeOf('f1')).not.toHaveProperty('orderAt')
  })

  it('places tabs without a date by list order only', () => {
    state.tree = [tab('x', 0), tab('y', 0), tab('z', 0)]
    moveNode('z', 'x', 'after')
    expect(byDate(state.tree).map((n) => n.id)).toEqual(['x', 'z', 'y'])
    expect(nodeOf('z')).not.toHaveProperty('orderAt')
  })
})
