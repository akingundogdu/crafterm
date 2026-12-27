import { sessionCloseService } from '@services'
import { setTabWorkStatus, unloadTab, unloadTabNow } from '@views/commands/commands'
import { isLoadedTab } from '@views/lazy-load/lazy-load'
import { codePanes, panes, pushNotification, requestSidebar, settings, state } from '@views/state/spine'
import { findTabByPane, tabPaneIds } from '@views/tree/tree'
import type { TabNode } from '@views/types/types'
import { findDoneStatus, resolveWorkStatuses } from '@views/work-status/work-status'
import { persistence } from '@repositories/persistence.service'
import { UITexts } from '@texts'

// Closes the tab of a Claude session that asked for it: marks it as done and unloads it. Never
// archives or removes anything. Main decides whether the terminals may stop, because it knows
// what runs in them.
export async function onSessionClose(paneStableId: string): Promise<void> {
  const pane = [...panes.values()].find((p) => p.stableId === paneStableId)
  const tab = pane && findTabByPane(state.tree, pane.id)
  if (!pane || !tab) return
  const others = tabPaneIds(tab).filter((id) => id !== pane.id)
  const decision = await sessionCloseService.decide({
    paneStableId,
    otherPaneIds: others.flatMap((id) => panes.get(id)?.stableId ?? []),
    hasOpenWork: others.some((id) => !!panes.get(id)?.isProcessView || !!codePanes.get(id)?.isDirty())
  })
  if (decision === 'drop') return
  // Not through changeTabWorkStatus: the action of the status could archive the tab.
  const done = findDoneStatus(resolveWorkStatuses(settings.workStatuses))
  if (done) setTabWorkStatus(tab.id, done.id)
  if (decision === 'unload') return unload(tab)
  const copy = UITexts.Terminal.sessionClose
  pushNotification(pane.id, pane.title, copy.group, done ? copy.keptDone(done.title) : copy.kept)
}

function unload(tab: TabNode): void {
  if (!isLoadedTab(tab)) return
  if (tab.id === state.activeTabId) return unloadTabNow(tab)
  // In the background: the terminal in front keeps the focus as it is.
  unloadTab(tab)
  requestSidebar()
  persistence.save()
}
