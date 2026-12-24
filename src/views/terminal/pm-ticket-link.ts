import type { Pane } from '@views/types/types'
import type { PmTicketLink } from '@services/pm-ticket/pm-ticket.types'
import { panes } from '@views/state/spine'
import { pmTicketService } from '@services'
import { UITexts } from '@texts'

// The PM ticket chip in a terminal's header. A pane is linked to its ticket by a file in
// main (written when the composer opens the ticket's terminal, or by Claude's own ticket
// commands); this module keeps the renderer's copy of those links and syncs the chip.
const links = new Map<string, PmTicketLink>()

function setLink(paneStableId: string, link: PmTicketLink | null): void {
  if (link) links.set(paneStableId, link)
  else links.delete(paneStableId)
}

// Show the pane's ticket key, or hide the chip when it has none. The daily-task chip
// beside it already shows the key for a terminal opened from that ticket, so the same key
// is not shown twice.
export function syncPmTicketChip(pane: Pane): void {
  const chip = pane.el.querySelector<HTMLElement>('.pane-header-ticket')
  if (!chip) return
  const link = links.get(pane.stableId)
  const dailyKey = pane.el.querySelector('.pane-daily-chip')?.textContent
  const isShown = !!link && link.key !== dailyKey
  chip.textContent = isShown ? link.key : ''
  chip.title = isShown ? UITexts.Terminal.pmTicket(link.key, link.release) : ''
  chip.style.display = isShown ? '' : 'none'
}

// A pane was created or restored: read the link it may already have.
export async function loadPmTicketLink(pane: Pane): Promise<void> {
  try {
    const found = await pmTicketService.readLinks([pane.stableId])
    setLink(pane.stableId, found[pane.stableId] ?? null)
  } catch {
    return // no answer from main: keep what is shown
  }
  syncPmTicketChip(pane)
}

// A link file was written, rewritten or removed.
export function onPmTicketLinkChanged(paneStableId: string, link: PmTicketLink | null): void {
  setLink(paneStableId, link)
  for (const pane of panes.values()) {
    if (pane.stableId === paneStableId) syncPmTicketChip(pane)
  }
}
