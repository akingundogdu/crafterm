import type { SidebarNode, TabNode } from '@views/types/types'
import type { SavedNode, SavedTabNode } from '@repositories/state.types'
import { flattenNodes, orderKey, ORDER_STEP } from './date-order'
import { savedTabPages } from './tree'

// Dates for the nodes that were saved before nodes had a creation date. A tab takes the date
// of its first Claude session; every other node keeps its place.

// Session id -> epoch ms of the session's first record. Null when the lookup failed.
export type SessionDates = Record<string, number> | null

const LOOKUP_TIMEOUT_MS = 10_000

// Tolerates a damaged layout: this runs while the tree is restored, which must not fail here.
function layoutSessionIds(node: SavedNode | undefined): string[] {
  if (!node) return []
  if (node.type !== 'leaf') return Array.isArray(node.children) ? node.children.flatMap(layoutSessionIds) : []
  return [node.claudeSessionId, node.stableId].filter((id): id is string => typeof id === 'string' && !!id)
}

// Every id under which a Claude session of the saved tab can be stored, over all its pages.
// A terminal's first session runs under its stable id.
export function savedTabSessionIds(tab: SavedTabNode): string[] {
  return [...new Set(savedTabPages(tab).flatMap((page) => layoutSessionIds(page.root)))]
}

// The earliest date found among the ids.
export function earliestDate(ids: string[], dates: Record<string, number>): number | undefined {
  const found = ids.map((id) => dates[id]).filter((at) => typeof at === 'number' && at > 0)
  return found.length ? Math.min(...found) : undefined
}

// Dates every undated node of the live tree in place. A tab with a known date gets it. Any other
// undated node goes right after the latest node before it in its list; with no dated node before
// it, it gets 1, 2, 3, ... in tree (pre-order) order, below any real date. Nodes that have a
// date keep it.
export function stampCreationDates(tree: SidebarNode[], dateOf: (tab: TabNode) => number | undefined): void {
  let next = 1
  const walk = (nodes: SidebarNode[]): void => {
    let latest: number | null = null
    for (const node of nodes) {
      const isDated = node.createdAt > 0
      const found = isDated || node.kind !== 'tab' ? undefined : dateOf(node)
      if (!isDated) node.createdAt = found ?? (latest === null ? next++ : latest + ORDER_STEP)
      if (isDated || found !== undefined || latest !== null) latest = Math.max(latest ?? 0, orderKey(node))
      if (node.kind !== 'tab') walk(node.children)
    }
  }
  walk(tree)
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('session date lookup timed out')), LOOKUP_TIMEOUT_MS)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

// Startup migration: looks up the sessions of the undated tabs and dates the tree. When the
// lookup fails nothing is dated, so the nodes stay undated on disk and the next launch tries
// again. Never throws.
export async function dateUndatedNodes(
  tree: SidebarNode[],
  sessionIdsByTab: Map<string, string[]>,
  lookup: (sessionIds: string[]) => Promise<SessionDates>
): Promise<void> {
  const undated = flattenNodes(tree).filter((node) => !(node.createdAt > 0))
  if (!undated.length) return
  try {
    const ids = new Set(undated.flatMap((node) => sessionIdsByTab.get(node.id) ?? []))
    const dates = await withTimeout(lookup([...ids]))
    if (!dates) {
      console.error('[crafterm] session date lookup failed, sidebar items stay undated')
      return
    }
    stampCreationDates(tree, (tab) => earliestDate(sessionIdsByTab.get(tab.id) ?? [], dates))
  } catch (err) {
    console.error('[crafterm] session date lookup failed, sidebar items stay undated:', err)
  }
}
