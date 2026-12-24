import type { LayoutNode } from '@views/types/types'
import {
  panes,
  browsers,
  docs,
  sqlPanes,
  diffPanes,
  filePanes,
  codePanes,
  state,
  poppedOut
} from '@views/state/spine'
import { buildContentBox } from './content-nodes'
import { activePage, allTabs, findTab, isEmptyPage, panesInLayout } from '@views/tree/tree'
import { mountPanes } from '@views/pane/pane'
import { autoFitTileFont, clearAutoFitFont } from '@views/terminal/terminal.store'
import {
  pageContainers,
  layoutSig,
  makePopoutFocus,
  persistResizedLayout,
  isSideBySide,
  sideBySideTabs,
  sideBySideLayout,
  pruneSideBySide,
  isFullyPoppedOut
} from './content.store'
import { buildPoppedOutPlaceholder } from './components/popped-out-placeholder'
import { buildAgentComposer, refreshAgentComposer } from './components/agent-composer'
import composerStore from './components/agent-composer.store'
import { buildSideBySideBar } from './components/side-by-side-bar'
import { buildEmptyPage } from './components/empty-page'

const contentEl = document.getElementById('content')!

// Global content-area refresher. `renderContent` rebuilds the active tab's pane
// tree (only when its layout signature changes), and `updatePaneHighlight`
// toggles the active outline. Both are stateless refreshers over the shared
// singletons, so they live as arrow methods on one module-level instance and
// are re-exported as thin wrappers.
class ContentController {
  // Built on first use, then kept in the DOM and toggled — the draft and the
  // selections it holds survive the whole session.
  private composerEl: HTMLElement | null = null
  private sideBySideEl: HTMLElement | null = null

  // No tab is active (fresh launch, every tab closed, Cmd+Shift+N): show the agent
  // composer instead of a blank area.
  private toggleComposer = (visible: boolean): void => {
    composerStore.setShown(visible)
    if (!visible) {
      if (this.composerEl) this.composerEl.style.display = 'none'
      return
    }
    if (!this.composerEl) {
      this.composerEl = buildAgentComposer()
      contentEl.appendChild(this.composerEl)
    } else {
      // Shown again: the sidebar's projects may have changed since.
      refreshAgentComposer()
    }
    this.composerEl.style.display = 'flex'
  }

  // A pane shown in a separate pop-out window leaves this placeholder behind.
  private buildPlaceholder = (paneId: string): HTMLElement => {
    return buildPoppedOutPlaceholder({
      title: panes.get(paneId)?.title || 'Terminal',
      onFocusClick: makePopoutFocus(paneId)
    })
  }

  private buildNode = (node: LayoutNode): HTMLElement => {
    if (node.type === 'leaf') {
      if (poppedOut.has(node.paneId)) {
        const ph = this.buildPlaceholder(node.paneId)
        ph.style.flexGrow = ''
        ph.style.flexShrink = ''
        ph.style.flexBasis = ''
        return ph
      }
      let leafEl =
        panes.get(node.paneId)?.el ??
        browsers.get(node.paneId)?.el ??
        docs.get(node.paneId)?.el ??
        sqlPanes.get(node.paneId)?.el ??
        diffPanes.get(node.paneId)?.el ??
        filePanes.get(node.paneId)?.el ??
        codePanes.get(node.paneId)?.el
      if (!leafEl) {
        leafEl = buildContentBox('pane-box')
      }
      // clear stale flex sizing left over from a previous split; a split parent
      // re-applies it below, while a sole/root pane falls back to CSS flex:1.
      leafEl.style.flexGrow = ''
      leafEl.style.flexShrink = ''
      leafEl.style.flexBasis = ''
      return leafEl
    }
    const container = buildContentBox('split ' + node.dir)
    // Skip children fully in a pop-out window: the remaining panes/tiles flex into
    // the space those windows freed. Each kept child remembers its ORIGINAL index so
    // its resizer still edits the right entries in node.sizes.
    const visible: { el: HTMLElement; idx: number }[] = []
    node.children.forEach((child, i) => {
      if (isFullyPoppedOut(child)) return
      const childEl = this.buildNode(child)
      childEl.style.flexGrow = String(node.sizes[i] ?? 1)
      childEl.style.flexShrink = '1'
      childEl.style.flexBasis = '0'
      visible.push({ el: childEl, idx: i })
    })
    // Whole subtree popped out (e.g. a side-by-side view with every tile detached):
    // nothing to show here. A tab collapsing to this falls back to the empty state
    // in renderContent before buildNode is reached.
    if (visible.length === 0) return container
    visible.forEach((v, k) => {
      container.appendChild(v.el)
      if (k < visible.length - 1) {
        const next = visible[k + 1]
        const rz = buildContentBox('resizer ' + node.dir)
        this.attachResizer(rz, node, v.el, next.el, v.idx, next.idx)
        container.appendChild(rz)
      }
    })
    return container
  }

  private attachResizer = (
    rz: HTMLElement,
    node: Extract<LayoutNode, { type: 'split' }>,
    elA: HTMLElement,
    elB: HTMLElement,
    idxA: number,
    idxB: number
  ): void => {
    rz.addEventListener('mousedown', (e) => {
      e.preventDefault()
      const horizontal = node.dir === 'row'
      const container = rz.parentElement as HTMLElement
      const rect = container.getBoundingClientRect()
      const total = horizontal ? rect.width : rect.height
      const startPos = horizontal ? e.clientX : e.clientY
      const a0 = node.sizes[idxA]
      const b0 = node.sizes[idxB]
      const sum = a0 + b0
      // A <webview> captures pointer events, so once the cursor crosses into a
      // browser pane the document stops receiving mousemove/mouseup and the drag
      // freezes. A full-screen transparent overlay above the webviews keeps the
      // events flowing to the document for the duration of the drag.
      const overlay = buildContentBox('resize-overlay')
      overlay.style.cursor = horizontal ? 'col-resize' : 'row-resize'
      document.body.appendChild(overlay)

      const onMove = (ev: MouseEvent): void => {
        const pos = horizontal ? ev.clientX : ev.clientY
        let f = a0 / sum + (pos - startPos) / total
        f = Math.max(0.1, Math.min(0.9, f))
        node.sizes[idxA] = f * sum
        node.sizes[idxB] = (1 - f) * sum
        elA.style.flexGrow = String(node.sizes[idxA])
        elB.style.flexGrow = String(node.sizes[idxB])
      }
      const onUp = (): void => {
        document.removeEventListener('mousemove', onMove)
        document.removeEventListener('mouseup', onUp)
        overlay.remove()
        document.body.style.cursor = ''
        persistResizedLayout()
      }
      document.addEventListener('mousemove', onMove)
      document.addEventListener('mouseup', onUp)
      document.body.style.cursor = horizontal ? 'col-resize' : 'row-resize'
    })
  }

  updatePaneHighlight = (): void => {
    document.querySelectorAll<HTMLElement>('.pane-box').forEach((box) => {
      box.classList.toggle('active', box.dataset.paneId === state.activePaneId)
    })
  }

  // The Cmd+clicked terminals, tiled by the view's own split layout (one row until
  // the user drags tiles into columns). Their pane elements are BORROWED from their
  // page containers (never re-created, so the terminals keep running); leaving the
  // view rebuilds those containers from their layouts. The layout goes through the
  // same buildNode as a tab's, so tiles get resizers and drop zones for free.
  private renderSideBySide = (): void => {
    const count = sideBySideTabs().filter((id) => findTab(state.tree, id)).length
    const root = sideBySideLayout()

    pageContainers.forEach((e) => (e.el.style.display = 'none'))
    this.toggleComposer(false)

    if (!this.sideBySideEl) {
      this.sideBySideEl = buildContentBox('side-by-side')
      contentEl.appendChild(this.sideBySideEl)
    }
    const host = this.sideBySideEl
    host.style.display = 'flex'
    host.replaceChildren(buildSideBySideBar(count))

    const grid = buildContentBox('side-by-side-grid')
    if (root) grid.appendChild(this.buildNode(root))
    host.appendChild(grid)
    mountPanes()
    if (root) {
      // Popped-out tiles are not on screen — skip their font auto-fit.
      const tileIds = panesInLayout(root).filter((id) => !poppedOut.has(id))
      requestAnimationFrame(() => {
        if (!isSideBySide()) return // view left before the frame ran; nothing to fit
        for (const id of tileIds) {
          const pane = panes.get(id)
          if (pane) autoFitTileFont(pane)
        }
      })
    }
    this.updatePaneHighlight()
  }

  renderContent = (): void => {
    // Drop containers for pages that no longer exist (closed pages and tabs).
    const livePageIds = new Set(allTabs(state.tree).flatMap((t) => t.pages.map((p) => p.id)))
    for (const [id, entry] of pageContainers) {
      if (!livePageIds.has(id)) {
        entry.el.remove()
        pageContainers.delete(id)
      }
    }
    // A closed tile's slot goes away and the rest re-tile (or the view ends).
    pruneSideBySide()
    if (isSideBySide()) {
      this.renderSideBySide()
      return
    }
    if (this.sideBySideEl) this.sideBySideEl.style.display = 'none'
    panes.forEach(clearAutoFitFont) // tiles return to the user's font outside the view
    const tab = state.activeTabId ? findTab(state.tree, state.activeTabId) : null
    const page = tab ? activePage(tab) : null
    // No tab, or every pane of the active page is in a pop-out window: there is
    // nothing to dock here, so show the empty/composer state instead of a
    // space-filling placeholder.
    if (!page || isFullyPoppedOut(page.root)) {
      pageContainers.forEach((e) => (e.el.style.display = 'none'))
      this.toggleComposer(true)
      return
    }
    this.toggleComposer(false)
    let entry = pageContainers.get(page.id)
    if (!entry) {
      const pageEl = buildContentBox('tab-content')
      contentEl.appendChild(pageEl)
      entry = { el: pageEl, sig: '' }
      pageContainers.set(page.id, entry)
    }
    // A page with no panes shows the empty-page panel (Terminal / Claude terminal).
    const empty = isEmptyPage(page)
    const sig = empty ? '#empty' : layoutSig(page.root)
    if (entry.sig !== sig) {
      entry.el.replaceChildren(empty && tab ? buildEmptyPage(tab.id, page.id) : this.buildNode(page.root))
      entry.sig = sig
    }
    pageContainers.forEach((e, id) => {
      e.el.style.display = id === page.id ? 'flex' : 'none'
    })
    mountPanes()
    this.updatePaneHighlight()
  }
}

export const contentController = new ContentController()
