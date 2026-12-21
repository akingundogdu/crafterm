import { Store } from '@geajs/core'
import type { TabNode } from '@views/types/types'
import { state } from '@views/state/spine'
import { findTab, panesInLayout } from '@views/tree/tree'
import { claudeStatusOfPanes } from '@views/screens/sidebar/sidebar.store'
import {
  addEmptyPage,
  confirmAndClosePage,
  confirmAndUnloadPage,
  isLoadedPage,
  movePage,
  renamePage,
  selectPage
} from '@views/commands/commands'
import { showContextMenu, type ContextMenuItem } from '@views/components/context-menu/context-menu'
import { UITexts } from '@texts'
import { isSideBySide } from '../content.store'

// The page strip above the panes: one chip per page of the active tab, plus "+".

export type PageBadge = 'waiting' | 'working'

export interface PageChip {
  id: string
  title: string
  isActive: boolean
  isUnloaded: boolean
  badge: PageBadge | null
}

// A page's badge from its Claude panes: a question waits on the user, a running
// session works. An idle or missing session shows nothing.
export function pageBadge(status: ReturnType<typeof claudeStatusOfPanes>): PageBadge | null {
  if (status === 'question') return 'waiting'
  if (status === 'in-progress') return 'working'
  return null
}

// The chips of a tab, in page order.
export function pageChipsOf(tab: TabNode): PageChip[] {
  return tab.pages.map((page) => ({
    id: page.id,
    title: page.title,
    isActive: page.id === tab.activePageId,
    isUnloaded: page.unloaded === true,
    badge: page.unloaded ? null : pageBadge(claudeStatusOfPanes(panesInLayout(page.root)))
  }))
}

export function chipClass(chip: PageChip): string {
  return [
    'page-strip-chip',
    chip.isActive ? 'page-strip-chip-active' : '',
    chip.isUnloaded ? 'page-strip-chip-unloaded' : '',
    chip.badge ? 'page-strip-chip-' + chip.badge : ''
  ]
    .filter(Boolean)
    .join(' ')
}

class PageStripStore extends Store {
  tabId: string | null = null
  chips: PageChip[] = []
  // Serialized chips of the last refresh; an unchanged strip is not re-rendered.
  private sig = ''

  // Re-read the active tab. Hidden (no tab id) while no tab is on screen or the
  // side-by-side view is up.
  refresh(): void {
    const tab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
    const shown = tab && tab.status !== 'archived' && !isSideBySide() ? tab : null
    const chips = shown ? pageChipsOf(shown) : []
    const sig = JSON.stringify([shown?.id ?? null, chips])
    if (sig === this.sig) return
    this.sig = sig
    this.tabId = shown?.id ?? null
    this.chips = chips
  }

  open(pageId: string): void {
    if (this.tabId) selectPage(this.tabId, pageId)
  }

  add(): void {
    if (this.tabId) addEmptyPage(this.tabId)
  }

  rename(pageId: string): void {
    if (this.tabId) void renamePage(this.tabId, pageId)
  }

  // Right-click on a chip: Rename / Unload / Close.
  showMenu(e: MouseEvent, pageId: string): void {
    if (this.tabId) showContextMenu(e, pageMenuItems(this.tabId, pageId))
  }

  // Drag a chip onto another to move it to that chip's position.
  private dragPageId: string | null = null

  dragStart(pageId: string): void {
    this.dragPageId = pageId
  }

  dropOn(pageId: string): void {
    const dragged = this.dragPageId
    this.dragPageId = null
    if (!this.tabId || !dragged || dragged === pageId) return
    const at = this.chips.findIndex((c) => c.id === pageId)
    if (at >= 0) movePage(this.tabId, dragged, at)
  }

  dragEnd(): void {
    this.dragPageId = null
  }
}

// The page actions of a chip's context menu. Unload is offered only while the page
// runs terminals.
export function pageMenuItems(tabId: string, pageId: string): ContextMenuItem[] {
  const page = findTab(state.tree, tabId)?.pages.find((p) => p.id === pageId)
  if (!page) return []
  const T = UITexts.Pages.menu
  const items: ContextMenuItem[] = [{ label: T.rename, run: () => void renamePage(tabId, pageId) }]
  if (isLoadedPage(page)) items.push({ label: T.unload, run: () => void confirmAndUnloadPage(tabId, pageId) })
  items.push({ label: T.close, danger: true, run: () => void confirmAndClosePage(tabId, pageId) })
  return items
}

const pageStripStore = new PageStripStore()
export default pageStripStore

export function refreshPageStrip(): void {
  pageStripStore.refresh()
}
