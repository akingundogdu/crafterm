import type { SidebarNode } from '@views/types/types'

// The order of the sidebar: every list of nodes is shown oldest first, by creation date.
// A manual drag overrides the date of one node with a position of its own (orderAt).

export interface Dated {
  createdAt: number // epoch ms; 0 = not dated yet
  orderAt?: number // position set by a manual drag; wins over createdAt
}

// Smallest gap between two neighbours that were given a position rather than a date. At
// epoch-ms size a number still has steps of 1/4096, so the sum is exact.
export const ORDER_STEP = 1 / 1024

export function orderKey(node: Dated): number {
  return node.orderAt ?? node.createdAt
}

// A sorted copy, oldest first. The sort is stable: equal keys keep their list order.
export function byDate<T extends Dated>(nodes: T[]): T[] {
  return [...nodes].sort((a, b) => orderKey(a) - orderKey(b))
}

let lastCreatedAt = 0

// The creation date of a new node. Always later than the one before it, so nodes made in
// the same millisecond keep the order they were made in.
export function nextCreatedAt(): number {
  lastCreatedAt = Math.max(Date.now(), lastCreatedAt + 1)
  return lastCreatedAt
}

// A persisted date or position, kept only when it is a finite number.
export function savedDate(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

// Every node of the tree, parents before their children.
export function flattenNodes(tree: SidebarNode[]): SidebarNode[] {
  return tree.flatMap((node) => ('children' in node ? [node, ...flattenNodes(node.children)] : [node]))
}

export interface DropPosition<T> {
  orderAt: number // position of the dropped node
  shifted: { node: T; orderAt: number }[] // nodes that had to make room for it
}

// Where a node lands when it is dropped right before or after `target`: halfway between the
// target and its neighbour among `others` (all nodes of the tree without the dropped one, in
// tree order). The neighbour is a global one, so the node is next to the target in every
// section. When the two are too close for a position in between, the nodes above move up by the
// smallest step, keeping their order. Null when the target has no date yet: it has no position
// to be next to, and undated nodes show in list order.
export function dropPosition<T extends Dated>(
  others: T[],
  target: T,
  mode: 'before' | 'after'
): DropPosition<T> | null {
  if (target.createdAt === 0 && target.orderAt === undefined) return null
  const sorted = byDate(others)
  const at = sorted.indexOf(target) + (mode === 'after' ? 1 : 0)
  if (at === 0) return { orderAt: orderKey(target) - 1, shifted: [] }
  if (at === sorted.length) return { orderAt: orderKey(target) + 1, shifted: [] }
  const low = orderKey(sorted[at - 1])
  const high = orderKey(sorted[at])
  const middle = (low + high) / 2
  if (low < middle && middle < high) return { orderAt: middle, shifted: [] }

  const orderAt = low + ORDER_STEP
  const shifted: DropPosition<T>['shifted'] = []
  let last = orderAt
  for (const node of sorted.slice(at)) {
    if (orderKey(node) > last) break
    last += ORDER_STEP
    shifted.push({ node, orderAt: last })
  }
  return { orderAt, shifted }
}
