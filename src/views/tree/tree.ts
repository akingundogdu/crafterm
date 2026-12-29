import type {
  Dir,
  LayoutNode,
  SidebarNode,
  TabNode,
  TabPage,
  FolderNode,
  ProjectNode,
  WorktreeNode
} from '@views/types/types'
import type { SavedLeaf, SavedNode, SavedTabNode, SavedTabPage } from '@repositories/state.types'
import { uid } from '@views/lib/uid'
import { nextCreatedAt } from './date-order'

// Folders, projects and worktrees all hold `children`; this narrows to any.
export function isContainer(node: SidebarNode): node is FolderNode | ProjectNode | WorktreeNode {
  return node.kind === 'folder' || node.kind === 'project' || node.kind === 'worktree'
}

// ===========================================================================
// Pane layout split-tree helpers (per terminal session)
// ===========================================================================

export function firstPaneOf(node?: LayoutNode | null): string | null {
  if (!node) return null
  if (node.type === 'leaf') return node.paneId
  for (const c of node.children) {
    const r = firstPaneOf(c)
    if (r) return r
  }
  return null
}

export function panesInLayout(node: LayoutNode, acc: string[] = []): string[] {
  if (node.type === 'leaf') acc.push(node.paneId)
  else node.children.forEach((c) => panesInLayout(c, acc))
  return acc
}

export function layoutContains(node: LayoutNode, paneId: string): boolean {
  if (node.type === 'leaf') return node.paneId === paneId
  return node.children.some((c) => layoutContains(c, paneId))
}

export function splitInLayout(
  node: LayoutNode,
  targetPaneId: string,
  newPaneId: string,
  dir: Dir
): LayoutNode {
  if (node.type === 'leaf') {
    if (node.paneId !== targetPaneId) return node
    return {
      type: 'split',
      dir,
      sizes: [0.5, 0.5],
      children: [
        { type: 'leaf', paneId: targetPaneId },
        { type: 'leaf', paneId: newPaneId }
      ]
    }
  }
  return { ...node, children: node.children.map((c) => splitInLayout(c, targetPaneId, newPaneId, dir)) }
}

// Move `dragId` next to `targetId` (drag-to-rearrange). `before` puts it on the
// left/top, otherwise right/bottom; `dir` is the split orientation.
export function movePaneInLayout(
  root: LayoutNode,
  dragId: string,
  targetId: string,
  dir: Dir,
  before: boolean
): LayoutNode | null {
  if (dragId === targetId) return root
  const pruned = removePaneFromLayout(root, dragId)
  if (!pruned) return null
  return insertBeside(pruned, targetId, dragId, dir, before)
}

function insertBeside(
  node: LayoutNode,
  targetId: string,
  leafId: string,
  dir: Dir,
  before: boolean
): LayoutNode {
  if (node.type === 'leaf') {
    if (node.paneId !== targetId) return node
    const dragged: LayoutNode = { type: 'leaf', paneId: leafId }
    return {
      type: 'split',
      dir,
      sizes: [0.5, 0.5],
      children: before ? [dragged, node] : [node, dragged]
    }
  }
  return { ...node, children: node.children.map((c) => insertBeside(c, targetId, leafId, dir, before)) }
}

export function removePaneFromLayout(node: LayoutNode, paneId: string): LayoutNode | null {
  if (node.type === 'leaf') return node.paneId === paneId ? null : node
  const kids = node.children
    .map((c) => removePaneFromLayout(c, paneId))
    .filter((c): c is LayoutNode => c !== null)
  if (kids.length === 0) return null
  if (kids.length === 1) return kids[0]
  return { ...node, children: kids }
}

// ===========================================================================
// Tab pages: each tab holds one or more pages, each with its own layout
// ===========================================================================

// The layout of a page that has no panes: an empty leaf. It is also the live
// placeholder of a dormant (unloaded or archived) page.
export function emptyLayout(): LayoutNode {
  return { type: 'leaf', paneId: '' }
}

// Default title of the page at 1-based position `n` in its tab.
export function defaultPageTitle(n: number): string {
  return `Page ${n}`
}

// The title of a page added to the tab: the first "Page N" not taken yet, counting
// from the page's position.
export function nextPageTitle(tab: TabNode): string {
  const taken = new Set(tab.pages.map((p) => p.title))
  let n = tab.pages.length + 1
  while (taken.has(defaultPageTitle(n))) n++
  return defaultPageTitle(n)
}

// A live page with no panes: it shows the empty-page panel (Terminal / Claude
// terminal). A dormant page also has an empty live root, but keeps a dormantRoot.
export function isEmptyPage(page: TabPage): boolean {
  return !page.unloaded && !page.dormantRoot && page.root.type === 'leaf' && page.root.paneId === ''
}

// The saved form of an empty page: the empty marker plus the Claude session it can
// resume, if any.
export function savedEmptyPage(page: TabPage): SavedLeaf {
  const leaf: SavedLeaf = { type: 'leaf', empty: true }
  if (page.resumeClaudeSessionId) leaf.claudeSessionId = page.resumeClaudeSessionId
  if (page.resumeCwd) leaf.cwd = page.resumeCwd
  return leaf
}

// Restore the resumable Claude session of an empty page from its saved layout.
export function applySavedEmptyPage(page: TabPage, saved: SavedNode): void {
  if (saved.type !== 'leaf' || !saved.empty) return
  page.resumeClaudeSessionId = saved.claudeSessionId
  page.resumeCwd = saved.cwd
}

// The pane to focus when the page is shown: the last focused one while it is still
// on the page, else the page's first pane. Null for an empty page.
export function pageFocusPane(page: TabPage): string | null {
  if (page.lastPaneId && layoutContains(page.root, page.lastPaneId)) return page.lastPaneId
  return firstPaneOf(page.root) || null
}

export function newTabPage(root: LayoutNode, title: string): TabPage {
  return { id: uid('pg'), title, root }
}

// The page fields of a new tab that holds the given layout as its single page.
export function singlePage(root: LayoutNode): Pick<TabNode, 'pages' | 'activePageId'> {
  const page = newTabPage(root, defaultPageTitle(1))
  return { pages: [page], activePageId: page.id }
}

// The page on screen when this tab is active. Falls back to the first page when
// the active id is stale.
export function activePage(tab: TabNode): TabPage {
  return tab.pages.find((p) => p.id === tab.activePageId) ?? tab.pages[0]
}

// The live layout of the tab's active page.
export function activeRoot(tab: TabNode): LayoutNode {
  return activePage(tab).root
}

// Every live pane id of the tab, over all of its pages, in page order.
export function tabPaneIds(tab: TabNode): string[] {
  const acc: string[] = []
  for (const page of tab.pages) panesInLayout(page.root, acc)
  return acc.filter((id) => id !== '')
}

export function tabHasPane(tab: TabNode, paneId: string): boolean {
  return tab.pages.some((p) => layoutContains(p.root, paneId))
}

// The page of the tab whose layout holds the given pane.
export function pageOfPane(tab: TabNode, paneId: string): TabPage | null {
  return tab.pages.find((p) => layoutContains(p.root, paneId)) ?? null
}

// Make the page that holds the given pane the tab's active page. No-op when no
// page of the tab holds it.
export function activatePageOfPane(tab: TabNode, paneId: string): void {
  const page = pageOfPane(tab, paneId)
  if (page) tab.activePageId = page.id
}

// A tab is unloaded when none of its pages has running terminals.
export function isTabUnloaded(tab: TabNode): boolean {
  return tab.pages.every((p) => p.unloaded === true)
}

// The pages of a saved tab, guarded: a well-formed `pages` list wins; otherwise the tab
// is one page holding `root` (state saved before pages, or a single plain page).
export function savedTabPages(saved: SavedTabNode): SavedTabPage[] {
  const list = Array.isArray(saved.pages)
    ? saved.pages.filter((p) => !!p && typeof p === 'object' && !!p.root && typeof p.root === 'object')
    : []
  if (!list.length) return [{ title: defaultPageTitle(1), root: saved.root }]
  return list.map((p, i) => ({
    title: typeof p.title === 'string' && p.title.trim() ? p.title : defaultPageTitle(i + 1),
    root: p.root
  }))
}

// Index of the saved tab's active page, clamped into [0, pageCount).
export function savedActivePageIndex(saved: SavedTabNode, pageCount: number): number {
  const i = saved.activePage
  return typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < pageCount ? i : 0
}

// The saved layouts of the tab's dormant pages (unloaded, or every page when archived).
export function dormantRoots(tab: TabNode): SavedNode[] {
  return tab.pages.flatMap((p) => (p.dormantRoot ? [p.dormantRoot] : []))
}

// ===========================================================================
// Sidebar tree helpers (folders + tabs)
// ===========================================================================

export interface Located {
  node: SidebarNode
  parent: SidebarNode[] // sibling list containing the node
  index: number
}

export function findById(tree: SidebarNode[], id: string): Located | null {
  for (let i = 0; i < tree.length; i++) {
    const node = tree[i]
    if (node.id === id) return { node, parent: tree, index: i }
    if (isContainer(node)) {
      const r = findById(node.children, id)
      if (r) return r
    }
  }
  return null
}

export function findTab(tree: SidebarNode[], tabId: string): TabNode | null {
  const r = findById(tree, tabId)
  return r && r.node.kind === 'tab' ? r.node : null
}

export function allTabs(tree: SidebarNode[], acc: TabNode[] = []): TabNode[] {
  for (const node of tree) {
    if (node.kind === 'tab') acc.push(node)
    else allTabs(node.children, acc)
  }
  return acc
}

// The tab whose layout contains the given pane (on any of its pages).
export function findTabByPane(tree: SidebarNode[], paneId: string): TabNode | null {
  return allTabs(tree).find((t) => tabHasPane(t, paneId)) ?? null
}

// A serialized (dormant) layout can nest — check every leaf for the session id.
function savedLayoutHasSession(node: SavedNode, sessionId: string): boolean {
  if (node.type === 'leaf') return node.claudeSessionId === sessionId
  return node.children.some((c) => savedLayoutHasSession(c, sessionId))
}

// The tab that owns a given Claude session. An archived or unloaded tab keeps its
// session id in the serialized dormantRoot; a live tab's id lives on a pane, resolved
// via the caller's `paneHasSession` (so this module stays free of the live-pane
// singleton). Used by resume so a session reopens under the node it belongs to — the
// ~/.claude history only records the session's cwd, which for a worktree session is
// often the main checkout, not the worktree dir.
export function findTabByClaudeSession(
  tree: SidebarNode[],
  sessionId: string,
  paneHasSession: (paneId: string) => boolean
): TabNode | null {
  return findPageByClaudeSession(tree, sessionId, paneHasSession)?.tab ?? null
}

// The tab AND the page that hold a Claude session, so resume can open that exact
// page (it may be an unloaded page that is not the tab's active one).
export function findPageByClaudeSession(
  tree: SidebarNode[],
  sessionId: string,
  paneHasSession: (paneId: string) => boolean
): { tab: TabNode; page: TabPage } | null {
  for (const tab of allTabs(tree)) {
    for (const page of tab.pages) {
      if (page.dormantRoot && (tab.status === 'archived' || page.unloaded)) {
        if (savedLayoutHasSession(page.dormantRoot, sessionId)) return { tab, page }
      } else if (panesInLayout(page.root).some(paneHasSession)) {
        return { tab, page }
      }
    }
  }
  return null
}

export function isDescendant(parent: SidebarNode, maybeChildId: string): boolean {
  if (!isContainer(parent)) return false
  return parent.children.some(
    (c) => c.id === maybeChildId || isDescendant(c, maybeChildId)
  )
}

// Folder nesting depth of a node id within the tree (top-level folder = 1).
export function depthOfFolder(tree: SidebarNode[], folderId: string, depth = 1): number {
  for (const node of tree) {
    if (node.kind !== 'folder') continue
    if (node.id === folderId) return depth
    const r = depthOfFolder(node.children, folderId, depth + 1)
    if (r) return r
  }
  return 0
}

// How many folder levels a subtree spans (a tab/empty folder = 0/1).
export function subtreeFolderDepth(node: SidebarNode): number {
  if (node.kind === 'tab') return 0
  const childDepths = node.children.map((c) =>
    c.kind === 'folder' || c.kind === 'worktree' ? subtreeFolderDepth(c) : 0
  )
  return 1 + (childDepths.length ? Math.max(...childDepths) : 0)
}

// Folder ancestors of a node, outermost first (empty when the node is top-level).
export function ancestorFolders(
  tree: SidebarNode[],
  id: string,
  trail: (FolderNode | WorktreeNode)[] = []
): (FolderNode | WorktreeNode)[] | null {
  for (const node of tree) {
    if (node.id === id) return trail
    if (node.kind === 'folder' || node.kind === 'worktree') {
      const r = ancestorFolders(node.children, id, [...trail, node])
      if (r) return r
    } else if (node.kind === 'project') {
      // descend into projects but don't add them to the folder trail
      const r = ancestorFolders(node.children, id, trail)
      if (r) return r
    }
  }
  return null
}

// Every container ancestor of a node, outermost first — projects included (unlike
// `ancestorFolders`, which skips them). Returns an empty array for a top-level node
// and null when the id is not in the tree.
export function ancestorChain(
  tree: SidebarNode[],
  id: string,
  trail: (FolderNode | ProjectNode | WorktreeNode)[] = []
): (FolderNode | ProjectNode | WorktreeNode)[] | null {
  for (const node of tree) {
    if (node.id === id) return trail
    if (!isContainer(node)) continue
    const r = ancestorChain(node.children, id, [...trail, node])
    if (r) return r
  }
  return null
}

// Pinned roots = pinned nodes with no pinned ancestor (rendered in the Pinned section).
export function collectPinnedRoots(tree: SidebarNode[], acc: SidebarNode[] = []): SidebarNode[] {
  for (const node of tree) {
    if (node.pinned) acc.push(node)
    else if (isContainer(node)) collectPinnedRoots(node.children, acc)
  }
  return acc
}

// Flip a node's pin. Pinning stamps the time; unpinning drops the stamp.
export function togglePinOn(node: SidebarNode, now: number): void {
  if (node.pinned) {
    node.pinned = false
    delete node.pinnedAt
  } else {
    node.pinned = true
    node.pinnedAt = now
  }
}

// A persisted pin time, kept only when it is a number.
export function savedPinnedAt(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

// Migration for pins saved before pin times existed. Every pinned node without a
// `pinnedAt` gets 1, 2, 3, ... in tree (pre-order) order, so the Pinned area keeps
// its old order. The small stamps sort below any real epoch-ms time. Stamps the
// live nodes in place (node identity is kept) and returns the same tree.
export function stampLegacyPins(tree: SidebarNode[]): SidebarNode[] {
  let next = 1
  const walk = (nodes: SidebarNode[]): void => {
    for (const node of nodes) {
      if (node.pinned && node.pinnedAt === undefined) node.pinnedAt = next++
      if (isContainer(node)) walk(node.children)
    }
  }
  walk(tree)
  return tree
}

export function makeFolder(id: string, name: string): FolderNode {
  return {
    kind: 'folder',
    id,
    name,
    color: null,
    collapsed: false,
    pinned: false,
    createdAt: nextCreatedAt(),
    children: []
  }
}

export function makeProject(id: string, name: string, path: string): ProjectNode {
  return {
    kind: 'project',
    id,
    name,
    path,
    color: null,
    collapsed: false,
    pinned: false,
    createdAt: nextCreatedAt(),
    children: []
  }
}

// The nearest enclosing project of a node id (for cmd+T auto-select).
// Returns null when the node exists but is in no project; null when not found too.
export function projectOf(tree: SidebarNode[], id: string): ProjectNode | null {
  const walk = (nodes: SidebarNode[], proj: ProjectNode | null): ProjectNode | null | false => {
    for (const node of nodes) {
      const here = node.kind === 'project' ? node : proj
      if (node.id === id) return here
      if (isContainer(node)) {
        const r = walk(node.children, here)
        if (r !== false) return r
      }
    }
    return false
  }
  const r = walk(tree, null)
  return r === false ? null : r
}
