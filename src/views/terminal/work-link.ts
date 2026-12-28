import type { SavedNode } from '@repositories/state.types'
import { flash, selectPage, selectPane } from '@views/commands/commands'
import { promptConfirm } from '@views/components/dialog/confirm'
import { panes, pushNotification, state } from '@views/state/spine'
import { allTabs, tabHasPane } from '@views/tree/tree'
import { workLinkService } from '@services'
import type { WorkLinkFailure, WorkLinkStart } from '@services/work-link/work-link.types'
import { UITexts } from '@texts'
import { openBackgroundSession, worktreeProjects } from './background-session'

// The window's side of the links that start the work on a ticket. Main checks each link and
// decides about it; this module shows the ticket's open session or opens a new one.
const copy = UITexts.WorkLink

const hasPane = (node: SavedNode, stableId: string): boolean =>
  node.type === 'leaf' ? node.stableId === stableId : node.children.some((child) => hasPane(child, stableId))

// Shows the first of these panes that is in the sidebar. One that is not loaded is loaded; an
// archived one is not open.
function showSession(paneStableIds: string[]): boolean {
  const tabs = allTabs(state.tree).filter((tab) => tab.status !== 'archived')
  for (const stableId of paneStableIds) {
    const pane = [...panes.values()].find((p) => p.stableId === stableId)
    if (pane && tabs.some((tab) => tabHasPane(tab, pane.id))) {
      selectPane(pane.id)
      return true
    }
    for (const tab of tabs) {
      const page = tab.pages.find(({ dormantRoot }) => dormantRoot && hasPane(dormantRoot, stableId))
      if (!page) continue
      selectPage(tab.id, page.id)
      return true
    }
  }
  return false
}

export async function onWorkLinkStart({ ref, paneStableIds }: WorkLinkStart): Promise<void> {
  if (showSession(paneStableIds)) return workLinkService.shown(ref)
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
    const isAllowed = await promptConfirm({
      title: copy.askTitle,
      message: copy.askMessage(key),
      confirmText: copy.allow,
      cancelText: copy.notNow,
      // Keys that were meant for a terminal must not say yes to a page.
      isClickOnly: true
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
