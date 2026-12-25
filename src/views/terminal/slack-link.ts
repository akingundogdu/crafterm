import type { Pane } from '@views/types/types'
import type { SlackFailure, SlackStatus } from '@services/slack/slack.types'
import { panes, pushNotification } from '@views/state/spine'
import { promptConfirm } from '@views/components/dialog/confirm'
import { slackService } from '@services'
import { UITexts } from '@texts'

// The renderer's side of "Connect to Slack": main owns the connections; this module keeps a
// copy of their status for the header chip and the menus.
let status: SlackStatus | null = null

const copy = UITexts.Slack

function isConnected(pane: Pane): boolean {
  return !!status?.connectedPaneIds.includes(pane.stableId)
}

// Show or hide the pane header's chip: "Slack" while connected, "Slack paused" while the
// connection waits for its session to be open again.
export function syncSlackChip(pane: Pane): void {
  const chip = pane.el.querySelector<HTMLElement>('.pane-header-slack')
  if (!chip) return
  const isPaused = !!status?.pausedPaneIds.includes(pane.stableId)
  chip.style.display = isConnected(pane) ? '' : 'none'
  chip.textContent = isPaused ? copy.chipPaused : copy.chip
  chip.title = isPaused ? copy.chipPausedTitle : copy.chipTitle
  chip.classList.toggle('pane-header-slack-paused', isPaused)
}

// Settings were changed, or a session was connected or disconnected.
export function onSlackStatusChanged(next: SlackStatus): void {
  status = next
  for (const pane of panes.values()) syncSlackChip(pane)
}

export async function loadSlackStatus(): Promise<void> {
  try {
    onSlackStatusChanged(await slackService.status())
  } catch {
    // no answer from main: the menu then says to set it up, and a later change event corrects it
  }
}

// A Slack failure of a connected session, as a card in the notifications panel. Main sends
// each failure once.
export function onSlackFailed({ paneStableId, reason }: SlackFailure): void {
  const pane = [...panes.values()].find((p) => p.stableId === paneStableId)
  pushNotification(pane?.id ?? '', pane?.title ?? copy.group, copy.group, copy.failures[reason])
}

function explain(message: string): Promise<boolean> {
  return promptConfirm({ title: copy.notConnectedTitle, message, confirmText: copy.gotIt })
}

export async function connectToSlack(pane: Pane): Promise<void> {
  if (!status?.isReady) {
    await explain(copy.failures.not_configured)
    return
  }
  const isConfirmed = await promptConfirm({
    title: copy.confirmTitle,
    message: copy.confirmMessage(pane.title, status.channelId),
    confirmText: copy.connect
  })
  if (!isConfirmed) return
  const result = await slackService.connect(pane.stableId, pane.title)
  if (!result.ok) await explain(copy.failures[result.reason])
}

// The connect/disconnect entry for a pane's menus, or null when the pane runs no Claude.
// A pane that is still connected keeps its way out in any case.
export function slackMenuItem(pane: Pane | undefined): { label: string; run: () => void } | null {
  if (!pane) return null
  if (isConnected(pane)) return { label: copy.disconnect, run: () => void slackService.disconnect(pane.stableId) }
  if (!pane.claude) return null
  return { label: status?.isReady ? copy.connect : copy.connectSetup, run: () => void connectToSlack(pane) }
}

// The same for a sidebar tab: one entry, or a submenu when several of its panes run Claude.
export function slackTabMenuItem(
  paneIds: string[]
): { label: string; run?: () => void; children?: { label: string; run: () => void }[] } | null {
  const entries = paneIds.flatMap((id) => {
    const pane = panes.get(id)
    const item = slackMenuItem(pane)
    return pane && item ? [{ title: pane.title, item }] : []
  })
  if (entries.length <= 1) return entries[0]?.item ?? null
  return {
    label: copy.group,
    children: entries.map(({ title, item }) => ({ label: `${item.label}: ${title}`, run: item.run }))
  }
}
