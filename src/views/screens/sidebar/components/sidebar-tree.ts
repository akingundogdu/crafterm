import type { SidebarNode, TabNode, WorktreeNode, ProjectNode, TabWorkStatus } from '@views/types/types'
import type { TreeView, TreeSection } from '@views/components/treeview/treeview'
import { UITexts } from '@texts'
import { state, settings, panes, requestSidebar } from '@views/state/spine'
import { persistence } from '@repositories/persistence.service'
import { toggleCollapsedId } from '@views/work-status/work-status'
import { paneCtxSuffix, tabCtxOf } from '@views/terminal/statusline-ctx'
import { allTabs, findById, isContainer, isTabUnloaded, tabPaneIds } from '@views/tree/tree'
import { byDate } from '@views/tree/date-order'
import { toggleCollapse, toggleTabDetails, setNodeGroup } from '@views/commands/commands'
import { isWorktreeContainer, worktreeProjectOf } from '@services/worktrees'
import {
  tabExpandable,
  tabDetail,
  plansForTab,
  claudeStatusOfTab,
  tabWorkStatus,
  tabPoppedOut,
  makeDockTabClick,
  workStatusTitle,
  folderCrumb,
  isMultiSelected,
  CLAUDE_STATUS_LABEL,
  CLAUDE_STATUS_TITLE,
  makeProcessRowClick,
  makeKillProcess,
  makePaneRowClick,
  makePageRowClick,
  makePlanRowClick,
  makeNewWorktreeClick
} from '../sidebar.store'
import { buildAdapter, type AdapterContext } from './tree-adapter'
import { showStatusAddMenu } from './context-menu-builder'
import { mountTree } from '@views/components/tree/tree'
import { isCountersEnabled, noteTreeRebuild } from '@services/profiler/profiler.counters'
import type { TreeRow, TreeSectionData, DetailRow, Badge, RowAction, TreeIcon, WorkStatusTone } from '@views/components/tree/tree'

// The bridge from the sidebar's `SidebarNode` model to the modern, data-driven
// `components/tree`. It builds each node's row DATA (icon / badges / detail /
// colour) — mirroring the legacy `slot-builders.ts`, but returning plain data
// instead of `HTMLElement`s — and reuses the existing `tree-adapter` for row
// BEHAVIOUR (select / activate / click / rename / move / colour / menu). The
// returned handle implements the same `TreeView<SidebarNode>` surface the legacy
// tree exposed, so `sidebar.ts` / `search-input` / `keyboard-nav` need no change
// beyond choosing which tree to mount.

// A terminal tab row has no icon; containers keep theirs.
export function iconOf(n: SidebarNode): TreeIcon | null {
  if (n.kind === 'project') return 'project'
  if (n.kind === 'worktree') return 'worktree'
  if (n.kind === 'folder') return n.feature ? 'worktree' : 'folder'
  return null
}

// Tooltip of a work-status pill: hand-set vs. derived from the tab's ticket.
function workStatusTooltip(n: TabNode, work: TabWorkStatus): string {
  return (n.markedStatus !== undefined ? 'Marked as ' : 'Ticket is in ') + workStatusTitle(work)
}

// Row modifiers: a tab with a work status is tinted with its status colour; an
// unloaded tab (terminals not running) is dimmed.
function extraClassOf(n: SidebarNode): string | undefined {
  if (n.kind === 'worktree' && n.archiving) return 'crtree-archiving'
  if (n.kind !== 'tab') return undefined
  const work = tabWorkStatus(n)
  const classes = [work ? 'crtree-work-status-' + work : '', isTabUnloaded(n) ? 'crtree-unloaded' : ''].filter(Boolean)
  return classes.length ? classes.join(' ') : undefined
}

// Trailing badges: Claude/task status pill, pop-out mark, folder child-count, pin dot.
function badgesOf(n: SidebarNode): Badge[] {
  const out: Badge[] = []
  if (n.kind === 'tab') {
    const work = tabWorkStatus(n)
    if (work) {
      out.push({
        kind: 'status',
        text: workStatusTitle(work),
        tone: `work-status-${work}`,
        title: workStatusTooltip(n, work)
      })
    } else {
      const cs = claudeStatusOfTab(n)
      if (cs) out.push({ kind: 'status', text: CLAUDE_STATUS_LABEL[cs], tone: cs, title: CLAUDE_STATUS_TITLE[cs] })
    }
    if (tabPoppedOut(n)) out.push({ kind: 'popout', text: '⧉', title: UITexts.Sidebar.poppedOutTitle })
  }
  if (n.kind === 'folder' || n.kind === 'project') {
    out.push({ kind: 'count', text: String(allTabs([n]).length), title: 'terminals in here' })
  }
  if (n.pinned) out.push({ kind: 'pin', title: UITexts.Sidebar.pinnedTitle })
  return out
}

// Hover actions: a popped-out terminal's "bring back", a worktrees container's
// quick "+ new worktree".
function actionsOf(n: SidebarNode): RowAction[] {
  if (n.kind === 'tab') {
    return tabPoppedOut(n) ? [{ glyph: '↩', title: UITexts.Sidebar.dockBackTitle, run: makeDockTabClick(n) }] : []
  }
  if (!isWorktreeContainer(n)) return []
  const proj = worktreeProjectOf(n)
  if (!proj) return []
  return [{ glyph: '+', title: UITexts.Sidebar.newWorktreeTitle, run: makeNewWorktreeClick(proj) }]
}

// Sub-rows for a worktree/project: its background processes (when expanded).
function processDetail(n: WorktreeNode | ProjectNode): DetailRow[] {
  if (n.collapsed) return []
  const procs = (n.processes ?? []).filter((p) => p.status !== 'archived')
  return procs.map((proc) => ({
    id: 'proc:' + proc.stableId,
    kind: 'process' as const,
    label: proc.title,
    done: proc.status === 'done',
    onClick: makeProcessRowClick(proc.stableId),
    onKill: makeKillProcess(proc.stableId)
  }))
}

// Sub-rows for a terminal tab (when its detail is expanded): info line, panes, plans.
function tabDetailRows(n: TabNode): DetailRow[] {
  if (!n.detailsOpen) return []
  const out: DetailRow[] = []
  const info = tabDetail(n)
  if (info) out.push({ id: 'info:' + n.id, kind: 'text', label: info })

  const paneIds = tabPaneIds(n)
  if (settings.sidebar.details.paneList && paneIds.length > 1) {
    for (const id of paneIds) {
      const pane = panes.get(id)
      const ctxSuffix = pane?.claude ? paneCtxSuffix(pane.stableId) : ''
      out.push({
        id: 'pane:' + id,
        kind: 'pane',
        label: (pane?.title || 'terminal') + ctxSuffix,
        onClick: makePaneRowClick(id)
      })
    }
  }
  for (const plan of plansForTab(n)) {
    out.push({
      id: 'plan:' + plan.path,
      kind: 'plan',
      label: plan.slug || plan.name.replace(/\.(md|mdx|mdc)$/i, ''),
      title: plan.path,
      onClick: makePlanRowClick(plan.path)
    })
  }
  return out
}

// Sub-rows for the pages of a terminal tab with more than one page, always shown.
function pageRows(n: TabNode): DetailRow[] {
  if (n.pages.length < 2 || n.status === 'archived') return []
  return n.pages.map((page) => ({
    id: 'page:' + page.id,
    kind: 'page' as const,
    label: page.title,
    current: page.id === n.activePageId,
    dim: page.unloaded === true,
    onClick: makePageRowClick(n.id, page.id)
  }))
}

function detailOf(n: SidebarNode): DetailRow[] {
  if (n.kind === 'worktree' || n.kind === 'project') return processDetail(n)
  if (n.kind === 'tab') return [...pageRows(n), ...tabDetailRows(n)]
  return []
}

// Fold or unfold one work-status section; the choice survives a restart.
export function toggleStatusCollapsed(id: string): void {
  settings.sidebar.collapsedStatuses = toggleCollapsedId(settings.sidebar.collapsedStatuses ?? [], id)
  persistence.save()
  requestSidebar()
}

export interface SidebarTreeContext extends AdapterContext {
  passesArchiveFilter: (n: SidebarNode) => boolean
}

export function createSidebarTree(host: HTMLElement, ctx: SidebarTreeContext): TreeView<SidebarNode> {
  const adapter = buildAdapter(ctx)
  const nodeById = new Map<string, SidebarNode>()
  let lastRaw: TreeSection<SidebarNode>[] = []

  const node = (id: string): SidebarNode | undefined => nodeById.get(id)

  // `withCrumb`: a top-level row of a section that shows folder paths (the
  // work-status sections, whose tabs may come from inside a folder or worktree).
  const toRow = (n: SidebarNode, withCrumb = false): TreeRow => {
    nodeById.set(n.id, n)
    const container = n.kind === 'folder' || n.kind === 'project' || n.kind === 'worktree'
    const children = container ? byDate(n.children.filter(ctx.passesArchiveFilter)).map((c) => toRow(c)) : undefined
    return {
      id: n.id,
      label: adapter.label(n),
      icon: iconOf(n),
      isContainer: container,
      collapsed: n.kind === 'tab' ? false : n.collapsed,
      children,
      expandable: n.kind === 'tab' ? tabExpandable(n) : false,
      expanded: n.kind === 'tab' ? n.detailsOpen : false,
      active: n.kind === 'tab' && n.id === state.activeTabId,
      multiSelected: n.kind === 'tab' && isMultiSelected(n.id),
      color: n.color ?? null,
      crumb: n.pinned || withCrumb ? folderCrumb(n.id) : null,
      ctx: n.kind === 'tab' ? tabCtxOf(n) : null,
      badges: badgesOf(n),
      actions: actionsOf(n),
      detail: detailOf(n),
      draggable: true,
      renamable: true,
      extraClass: extraClassOf(n)
    }
  }

  const toSections = (sections: TreeSection<SidebarNode>[]): TreeSectionData[] => {
    nodeById.clear()
    return sections.map((s, i) => {
      const header = s.header ?? null
      const group = !!header && header.classList.contains('group-header')
      const label = header ? (header.textContent ?? '') : undefined
      return {
        id: 'sec:' + i,
        label,
        group,
        ungrouped: group && label === 'Ungrouped',
        key: s.key,
        collapsible: !!s.collapsible,
        collapsed: !!s.collapsed,
        addable: !!s.addable,
        color: s.color ?? null,
        rows: s.nodes.map((n) => toRow(n, !!s.crumbs))
      }
    })
  }

  const panel = mountTree(host, {
    onSelect: (id) => adapter.onSelect?.(id ? node(id) ?? null : null),
    onActivate: (id) => {
      const n = node(id)
      if (n) adapter.onActivate?.(n)
    },
    onToggle: (id) => {
      const n = node(id)
      if (!n) return
      if (n.kind === 'tab') toggleTabDetails(n.id)
      else toggleCollapse(n.id)
    },
    onClick: (id, e) => {
      const n = node(id)
      return n ? adapter.onClick?.(n, e) : undefined
    },
    onRename: (id, name) => {
      const n = node(id)
      if (n) adapter.onRename?.(n, name)
    },
    onMove: (dragId, targetId, pos) => {
      if (targetId) adapter.onMove?.(dragId, targetId, pos)
    },
    onColor: (id, c) => {
      const n = node(id)
      if (n) adapter.onColor?.(n, c)
    },
    onSetGroup: (dragId, group) => {
      const r = findById(state.tree, dragId)
      if (r && isContainer(r.node)) setNodeGroup(dragId, group)
    },
    onToggleSection: (key) => toggleStatusCollapsed(key),
    onAddToSection: (key, e) => showStatusAddMenu(e, key),
    menu: (id) => {
      const n = node(id)
      return n ? adapter.menu?.(n) ?? [] : []
    },
    colorOf: (id) => {
      const n = node(id)
      return n ? adapter.color?.(n) ?? null : null
    },
    numbered: false
  })

  const rebuild = (): void => {
    const started = performance.now()
    panel.setSections(toSections(lastRaw))
    // Feed the profiler's rebuild timing (a no-op unless a session is running).
    // Counting visible rows allocates, so it is guarded behind the same flag.
    if (isCountersEnabled()) noteTreeRebuild(performance.now() - started, panel.visibleIds().length)
  }

  return {
    get selectedId() {
      return panel.selectedId
    },
    set selectedId(id: string | null) {
      panel.selectedId = id
    },
    render(roots: SidebarNode[]) {
      lastRaw = [{ nodes: roots }]
      rebuild()
    },
    renderSections(sections: TreeSection<SidebarNode>[]) {
      lastRaw = sections
      rebuild()
    },
    setFilter(query: string) {
      panel.setFilter(query)
    },
    handleKey(e: KeyboardEvent) {
      panel.handleKey(e)
    },
    select(id: string | null) {
      panel.select(id)
    },
    selectFirst() {
      panel.selectFirst()
    },
    beginRename(id: string) {
      panel.beginRename(id)
    },
    visibleNodes() {
      return panel
        .visibleIds()
        .map((id) => nodeById.get(id))
        .filter((n): n is SidebarNode => n !== undefined)
    },
    refreshDynamic() {
      rebuild()
    }
  }
}
