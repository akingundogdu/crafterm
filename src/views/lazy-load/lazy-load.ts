import type { SavedNode } from '@repositories/state.types'
import type { SidebarNode } from '@views/types/types'

// Lazy terminal loading: which non-archived tabs spawn their terminals at startup.
// Pure over its inputs (no DOM, no live panes), so the rule is unit-testable.

// Pseudo entries of loadAtStartup. Any other entry is a work-status id.
export const LAZY_LOAD_PINNED = 'pinned'
export const LAZY_LOAD_NO_STATUS = 'none'

export interface LazyLoadRule {
  enabled: boolean
  loadAtStartup: string[]
}

export const DEFAULT_LAZY_LOAD: LazyLoadRule = { enabled: true, loadAtStartup: [] }

// Validates the saved rule. A missing or malformed field keeps its default; non-string
// entries and duplicates are dropped.
export function parseLazyLoad(raw: unknown): LazyLoadRule {
  if (!raw || typeof raw !== 'object') return { enabled: DEFAULT_LAZY_LOAD.enabled, loadAtStartup: [] }
  const r = raw as Record<string, unknown>
  const enabled = typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_LAZY_LOAD.enabled
  const ids = Array.isArray(r.loadAtStartup)
    ? r.loadAtStartup.filter((x): x is string => typeof x === 'string')
    : []
  return { enabled, loadAtStartup: [...new Set(ids)] }
}

export interface StartupLoadInput {
  hasPopout: boolean
  pinned: boolean
  // Effective work status id of the tab, or null when it has none.
  status: string | null
}

// Whether a non-archived tab loads its terminals at startup. Disabled: everything
// loads. Otherwise a tab with a pop-out always loads; the rest load when their pinned
// state or their work status (or the "no status" bucket) is listed in loadAtStartup.
export function shouldLoadAtStartup(input: StartupLoadInput, rule: LazyLoadRule): boolean {
  if (!rule.enabled) return true
  if (input.hasPopout) return true
  if (input.pinned && rule.loadAtStartup.includes(LAZY_LOAD_PINNED)) return true
  if (input.status === null) return rule.loadAtStartup.includes(LAZY_LOAD_NO_STATUS)
  return rule.loadAtStartup.includes(input.status)
}

// A tab whose terminals are running: not archived, and at least one of its pages is
// loaded.
export function isLoadedTab(tab: { status?: string; pages: { unloaded?: boolean }[] }): boolean {
  return tab.status !== 'archived' && tab.pages.some((page) => !page.unloaded)
}

// A saved layout holds a pop-out window somewhere in its leaves.
export function savedLayoutHasPopout(node: SavedNode): boolean {
  if (node.type === 'leaf') return !!node.popout
  return node.children.some(savedLayoutHasPopout)
}

// Number of terminal panes (leaves) in a saved layout. An empty page has none.
export function savedLayoutLeafCount(node: SavedNode): number {
  if (node.type === 'leaf') return node.empty ? 0 : 1
  return node.children.reduce((sum, child) => sum + savedLayoutLeafCount(child), 0)
}

// Daily-task ids of the leaves of a saved layout, in order. A leaf keeps its ticket
// in `tickets[0]` with the legacy `dailyTaskId` as fallback, as buildLayout reads it.
export function savedLayoutTaskIds(node: SavedNode, acc: string[] = []): string[] {
  if (node.type === 'leaf') {
    const id = node.tickets?.[0] ?? node.dailyTaskId
    if (id) acc.push(id)
  } else {
    node.children.forEach((c) => savedLayoutTaskIds(c, acc))
  }
  return acc
}

// Whether a tab is pinned itself or sits inside a pinned container (project, folder
// or worktree at any depth).
export function tabIsPinnedInTree(tree: SidebarNode[], tabId: string): boolean {
  const walk = (nodes: SidebarNode[], pinnedAbove: boolean): boolean | null => {
    for (const n of nodes) {
      if (n.kind === 'tab') {
        if (n.id === tabId) return pinnedAbove || n.pinned
        continue
      }
      const found = walk(n.children, pinnedAbove || n.pinned)
      if (found !== null) return found
    }
    return null
  }
  return walk(tree, false) ?? false
}
