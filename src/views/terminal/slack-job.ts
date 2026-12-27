import { flattenProjects } from '@views/catalog/catalog'
import { createWorktreeInTerminal, setTabWorkStatus } from '@views/commands/commands'
import { settings, state } from '@views/state/spine'
import { findWorkStatus, resolveWorkStatuses } from '@views/work-status/work-status'
import { slackService } from '@services'
import { norm } from '@services/domain/worktree-path'
import { moveToSlackFolder } from '@services/worktrees'
import type { SlackJobStart } from '@services/slack/slack.types'

// The work status of a session whose job names none.
const DEFAULT_STATUS = 'progress'

// Opens the session of a job from Slack behind whatever the user is doing: a new worktree, its
// terminal, and Claude with the job's prompt. Main decides everything about the job. It names
// the checkout, once per job, and connects the pane to the thread when Claude runs in it.
export async function onSlackJobStart({ id, branch, title, paneStableId, promptFile }: SlackJobStart): Promise<void> {
  // Without worktree support the new worktree would never show up in the sidebar.
  const projects = flattenProjects(state.tree).filter((p) => p.path && (p.supportWorktree || p.iosApp))
  // The sidebar may still be loading; main asks again until it gets an answer.
  if (!projects.length) return
  const statuses = resolveWorkStatuses(settings.workStatuses)
  const titles = statuses.map((s) => ({ id: s.id, title: s.title }))
  const place = await slackService.prepareJob(id, projects.map((p) => p.path), titles)
  const project = place && projects.find((p) => p.path === place.path)
  if (!project) return
  const status = findWorkStatus(statuses, place.statusId ?? DEFAULT_STATUS)
  let isOk = false
  try {
    const { nodeId, existed } = await createWorktreeInTerminal({
      project,
      repoRoot: norm(project.path),
      branch,
      base: place.base,
      placement: 'tab',
      parentFolderId: project.id,
      title,
      titleLocked: true,
      claudePromptFile: promptFile,
      paneStableId,
      isBackground: () => true,
      isNewOnly: true,
      onWorktreeNode: (node) => {
        const isMoved = moveToSlackFolder(project, node)
        console.info(`[slack] job ${id} worktree ${isMoved ? 'in the Slack folder' : 'left where it was'}`)
      },
      // Not through changeTabWorkStatus: the action of a status may unload the new session.
      onOpened: ({ tabId }) => {
        if (status) setTabWorkStatus(tabId, status.id)
      }
    })
    isOk = nodeId !== null && !existed
  } catch {
    // main tells the thread that the worktree failed
  }
  await slackService.jobOpened(id, isOk)
}
