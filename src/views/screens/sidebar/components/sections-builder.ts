import type { SidebarNode } from '@views/types/types'
import type { TreeSection } from '@views/components/treeview/treeview'
import { UITexts } from '@texts'
import { state, settings } from '@views/state/spine'
import { collectPinnedRoots, isContainer } from '@views/tree/tree'
import { byDate } from '@views/tree/date-order'
import { recencyBucket, maxActivityOf, stripPinned, splitTreeByStatus } from '../sidebar.store'
import { resolveWorkStatuses } from '@views/work-status/work-status'
import { sectionLabel, groupHeader } from './section-label'

// Build the section list: one section per work status (settings order), then Pinned,
// then Free / group buckets (or recency buckets). A status section holds every tab with
// that status, pinned or not, from anywhere in the sidebar. A collapsed one keeps its
// header only (no rows). Its loaded tabs come first, the unloaded ones below them. Tabs
// moved into a status section leave their old place. The nodes of every section are ordered by
// date, oldest first; the tree sorts the children of a container the same way.
// `passesArchiveFilter` is injected by the shell (it owns the archived-view flag).
export function buildSections(passesArchiveFilter: (n: SidebarNode) => boolean): TreeSection<SidebarNode>[] {
  const sections: TreeSection<SidebarNode>[] = []

  const split = splitTreeByStatus(state.tree, passesArchiveFilter)
  const collapsed = settings.sidebar.collapsedStatuses ?? []
  for (const status of resolveWorkStatuses(settings.workStatuses)) {
    const tabs = split.groups[status.id] ?? []
    if (!tabs.length) continue
    const isCollapsed = collapsed.includes(status.id)
    sections.push({
      key: status.id,
      header: sectionLabel(status.title),
      nodes: isCollapsed ? [] : tabs,
      crumbs: true,
      collapsible: true,
      collapsed: isCollapsed,
      addable: true,
      color: status.color
    })
  }

  const pinnedRoots = collectPinnedRoots(split.rest).filter(passesArchiveFilter)
  if (pinnedRoots.length) {
    sections.push({ header: sectionLabel(UITexts.Sidebar.sections.pinned), nodes: byDate(pinnedRoots) })
  }

  const main = stripPinned(split.rest).filter(passesArchiveFilter)

  if (settings.sidebar.groupByRecency) {
    // Time-based bucketing across every non-pinned row (tabs + containers).
    const buckets: Record<'today' | 'yesterday' | 'earlier', SidebarNode[]> = {
      today: [],
      yesterday: [],
      earlier: []
    }
    for (const n of main) buckets[recencyBucket(maxActivityOf(n))].push(n)
    const labels: Record<'today' | 'yesterday' | 'earlier', string> = {
      today: 'Today',
      yesterday: 'Yesterday',
      earlier: 'Earlier'
    }
    for (const key of ['today', 'yesterday', 'earlier'] as const) {
      if (buckets[key].length) {
        sections.push({ header: sectionLabel(labels[key]), nodes: byDate(buckets[key]) })
      }
    }
    return sections
  }

  const freeTabs = main.filter((n) => n.kind === 'tab')
  const containers = main.filter((n) => n.kind !== 'tab')
  if (freeTabs.length) {
    sections.push({ header: sectionLabel(UITexts.Sidebar.sections.free), nodes: byDate(freeTabs) })
  }

  const groupOf = (n: SidebarNode): string => (isContainer(n) ? n.group || '' : '')
  if (!containers.some((n) => groupOf(n))) {
    if (containers.length) sections.push({ nodes: byDate(containers) })
    return sections
  }

  const groups = new Map<string, SidebarNode[]>()
  const order: string[] = []
  for (const n of containers) {
    const g = groupOf(n)
    if (!groups.has(g)) {
      groups.set(g, [])
      order.push(g)
    }
    groups.get(g)!.push(n)
  }
  for (const g of order.filter((x) => x)) {
    sections.push({ header: groupHeader(g), nodes: byDate(groups.get(g)!) })
  }
  const ungrouped = groups.get('') ?? []
  if (ungrouped.length) sections.push({ header: groupHeader('Ungrouped', true), nodes: byDate(ungrouped) })
  return sections
}
