import { describe, it, expect, vi } from 'vitest'
import type { SidebarNode } from '@views/types/types'

vi.mock('@texts', () => ({ UITexts: {} }))
vi.mock('@views/state/spine', () => ({ state: {}, settings: {}, panes: new Map(), requestSidebar: vi.fn() }))
vi.mock('@repositories/persistence.service', () => ({ persistence: {} }))
vi.mock('@views/work-status/work-status', () => ({}))
vi.mock('@views/terminal/statusline-ctx', () => ({}))
vi.mock('@views/commands/commands', () => ({}))
vi.mock('@services/worktrees', () => ({}))
vi.mock('@views/screens/sidebar/sidebar.store', () => ({}))
vi.mock('@views/screens/sidebar/components/tree-adapter', () => ({}))
vi.mock('@views/screens/sidebar/components/context-menu-builder', () => ({}))
vi.mock('@views/components/tree/tree', () => ({}))
vi.mock('@services/profiler/profiler.counters', () => ({}))

const { iconOf } = await import('@views/screens/sidebar/components/sidebar-tree')

const node = (n: Record<string, unknown>): SidebarNode => n as unknown as SidebarNode

describe('sidebar row icon', () => {
  it('gives a terminal tab row no icon', () => {
    expect(iconOf(node({ kind: 'tab' }))).toBeNull()
  })

  it('keeps the container icons', () => {
    expect(iconOf(node({ kind: 'project' }))).toBe('project')
    expect(iconOf(node({ kind: 'worktree' }))).toBe('worktree')
    expect(iconOf(node({ kind: 'folder' }))).toBe('folder')
    expect(iconOf(node({ kind: 'folder', feature: true }))).toBe('worktree')
  })
})
