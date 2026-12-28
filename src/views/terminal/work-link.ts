import type { SavedNode } from '@repositories/state.types'
import { flash, selectPage, selectPane } from '@views/commands/commands'
import { promptUnasked } from '@views/components/dialog/confirm'
import { panes, poppedOut, pushNotification, settings, state } from '@views/state/spine'
import { allTabs, tabHasPane } from '@views/tree/tree'
import type { TabNode } from '@views/types/types'
import { findWorkStatus, resolveWorkStatuses } from '@views/work-status/work-status'
import { isDoneTitle } from '@models/done-status'
import { terminalService, workLinkService } from '@services'
import type { WorkLinkFailure, WorkLinkStart } from '@services/work-link/work-link.types'
import { UITexts } from '@texts'
import { openBackgroundSession, worktreeProjects } from './background-session'

// The window's side of the links that start the work on a ticket. Main checks each link and
// decides about it; this module shows the ticket's open session or opens a new one.
const copy = UITexts.WorkLink

// Whether loading the node brings back the Claude session of the pane.
const hasSession = (node: SavedNode, stableId: string): boolean =>
  node.type === 'leaf'
    ? node.stableId === stableId && node.claude === true
    : node.children.some((child) => hasSession(child, stableId))

function isMarkedDone({ markedStatus }: TabNode): boolean {
  const status = markedStatus && findWorkStatus(resolveWorkStatuses(settings.workStatuses), markedStatus)
  return !!status && isDoneTitle(status.title)
}

// Shows the first of these panes that is in the sidebar, in the window it is in. One that is not
// loaded is loaded; one that is archived or marked as done is no open session.
function showSession(paneStableIds: string[]): 'main' | 'popout' | null {
  const tabs = allTabs(state.tree).filter((tab) => tab.status !== 'archived' && !isMarkedDone(tab))
  for (const stableId of paneStableIds) {
    const pane = [...panes.values()].find((p) => p.stableId === stableId)
    if (pane && tabs.some((tab) => tabHasPane(tab, pane.id))) {
      if (poppedOut.has(pane.id)) {
        terminalService.popoutFocus(pane.id)
        return 'popout'
      }
      selectPane(pane.id)
      return 'main'
    }
    for (const tab of tabs) {
      const page = tab.pages.find(({ dormantRoot }) => dormantRoot && hasSession(dormantRoot, stableId))
      if (!page) continue
      selectPage(tab.id, page.id)
      return 'main'
    }
  }
  return null
}

export async function onWorkLinkStart({ ref, paneStableIds }: WorkLinkStart): Promise<void> {
  const shownIn = showSession(paneStableIds)
  if (shownIn) return workLinkService.shown(ref, shownIn === 'popout')
  const projects = worktreeProjects()
  const place = await workLinkService.prepare(ref, projects.map((p) => p.path))
  const project = place && projects.find((p) => p.path === place.path)
  if (!project) return
  await workLinkService.opened(ref, await openBackgroundSession(project, place))
}

let isAsking = false

// Asks whether links may start sessions. Main repeats the question until it has an answer.
export async function onWorkLinkAsk({ key }: { key: string }): Promise<void> {
  if (isAsking) return
  isAsking = true
  try {
    const isAllowed = await promptUnasked({
      title: copy.askTitle,
      message: copy.askMessage(key),
      confirmText: copy.allow,
      cancelText: copy.notNow
    })
    await workLinkService.answer(isAllowed)
  } finally {
    isAsking = false
  }
}

export function onWorkLinkFailed({ key, reason }: WorkLinkFailure): void {
  pushNotification('', key, copy.group, copy.failures[reason])
  // The panel with the notifications may be hidden.
  flash(copy.notStarted(key))
}

// Called once the sidebar is restored: before that no open session could be found.
export function listenForWorkLinks(): void {
  workLinkService.onStart((start) => void onWorkLinkStart(start))
  workLinkService.onAsk((link) => void onWorkLinkAsk(link))
  workLinkService.onReveal(({ paneStableIds }) => void showSession(paneStableIds))
  workLinkService.onFailed(onWorkLinkFailed)
  void workLinkService.ready()
}
