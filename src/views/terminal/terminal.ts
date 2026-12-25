import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { buildTermHost, buildTermBox, buildPaneStatus, buildRenameInput } from './terminal-nodes'
import type { Pane } from '@views/types/types'
import { panes, settings, resolveTheme, requestSidebar } from '@views/state/spine'
import { persistence } from '@repositories/persistence.service'
import { terminalService } from '@services'
import { onPaneTitle, applyPaneRenameToTab } from './osc-title'
import { onBell } from './activity-detection'
import { refreshPaneInfo } from './pane-info'
import { loadPmTicketLink } from './pm-ticket-link'
import { syncSlackChip } from './slack-link'
import { setupPaneDnd } from '@views/pane/pane'
import { isPaneTiled } from '@views/screens/content/content.store'
import { createPaneHeader } from './components/pane-header'
import type { CreatePaneOptions } from './terminal.types'
import {
  pushResize,
  applyPaneTheme,
  makeLinkProvider,
  createPaneState,
  autoFitTileFont,
  makeCustomKeyHandler,
  makeDataHandler,
  makeTaskChipClick,
  makeMenuClick,
  makePopOutClick,
  makeCloseClick,
  makeSelectPane,
  makeFileDrop
} from './terminal.store'

export type { CreatePaneOptions } from './terminal.types'
export {
  PANE_BG_PALETTE,
  setPaneBackground,
  mountPanes,
  destroyPane,
  applyAppearance,
  adjustActivePaneFontSize,
  resetActivePaneFontSize
} from './terminal.store'

export async function createPane(cwd?: string, opts?: CreatePaneOptions): Promise<string> {
  const stableId = opts?.attachId || opts?.stableId || crypto.randomUUID()
  // Exposed to the shell as CRAFTERM_PANE_ID; the renderer-supplied value wins
  // over anything the caller might have placed in opts.env.
  const env = { ...(opts?.env ?? {}), CRAFTERM_PANE_ID: stableId }
  // Attach mode: this pane is a VIEW onto an already-running background process
  // (its PTY id === the process stableId). Skip spawning — the PTY already exists
  // in main; closing this view must not kill it.
  const id = opts?.attachId ? opts.attachId : await terminalService.createPty({ cwd, env, shell: opts?.shell })

  const term = new Terminal({
    fontFamily: settings.font.family,
    fontSize: settings.font.size,
    cursorBlink: true,
    allowProposedApi: true,
    theme: resolveTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)

  const { header, htitle } = createPaneHeader({
    onTaskChipClick: makeTaskChipClick(id),
    onMenuClick: makeMenuClick(id),
    onPopOutClick: makePopOutClick(id),
    onCloseClick: makeCloseClick(id)
  })

  // The xterm mount target — kept imperative so xterm attaches to the exact node.
  const host = buildTermHost()
  const statusEl = buildPaneStatus()
  const box = buildTermBox(id, makeSelectPane(id))
  box.append(header, host, statusEl)
  setupPaneDnd(box, header, id)

  // Finder → terminal: dropping a file onto the xterm area types its path.
  const fileDrop = makeFileDrop(id)
  host.addEventListener('dragover', fileDrop.onDragOver)
  host.addEventListener('drop', fileDrop.onDrop)

  const pane = createPaneState({ id, stableId, term, fit, el: box, host, statusEl, htitle, cwd, isProcessView: !!opts?.attachId })

  term.attachCustomKeyEventHandler(makeCustomKeyHandler(id))
  term.registerLinkProvider(makeLinkProvider(term))
  term.onData(makeDataHandler(pane, id))
  term.onBell(() => onBell(pane))
  term.onTitleChange((t) => onPaneTitle(pane, t))
  header.addEventListener('dblclick', () => startPaneRename(pane))

  const ro = new ResizeObserver(() => {
    if (!host.isConnected || host.clientWidth === 0) return
    try {
      // A tiled terminal re-fits its FONT to the new width (dragging the splitter
      // or resizing the window), not just its column count — otherwise the font
      // computed at first tile-up stays and the content clips. autoFitTileFont
      // also grows back toward the user's size when the tile widens. A normal
      // (non-tiled) pane keeps the plain column fit.
      if (isPaneTiled(id)) autoFitTileFont(pane)
      else {
        fit.fit()
        pushResize(pane)
      }
    } catch {
      /* ignore */
    }
  })
  ro.observe(host)
  pane.ro = ro

  panes.set(id, pane)
  applyPaneTheme(pane)
  void refreshPaneInfo(pane)
  void loadPmTicketLink(pane)
  syncSlackChip(pane)
  return id
}

export function startPaneRename(pane: Pane): void {
  const header = pane.el.querySelector('.pane-header')
  if (!header) return
  const done = (commit: boolean): void => {
    if (commit) {
      const v = input.value.trim()
      if (v) {
        pane.title = v
        pane.titleLocked = true
        pane.htitle.textContent = v
        applyPaneRenameToTab(pane)
      }
    }
    if (input.parentElement === header) header.replaceChild(pane.htitle, input)
    persistence.save()
    requestSidebar()
  }
  const input = buildRenameInput(
    (e: KeyboardEvent) => {
      e.stopPropagation()
      if (e.key === 'Enter') done(true)
      else if (e.key === 'Escape') done(false)
    },
    () => done(true)
  )
  input.value = pane.title
  header.replaceChild(input, pane.htitle)
  input.focus()
  input.select()
}
