import { settings } from '@views/state/spine'
import { resolveWorkStatuses } from '@views/work-status/work-status'
import { slackService } from '@services'
import { moveToSlackFolder } from '@services/worktrees'
import type { SlackJobStart } from '@services/slack/slack.types'
import { openBackgroundSession, worktreeProjects } from './background-session'

// Opens the session of a job from Slack behind whatever the user is doing. Main decides
// everything about the job. It names the checkout, once per job, and connects the pane to the
// thread when Claude runs in it.
export async function onSlackJobStart({ id, branch, title, paneStableId, promptFile }: SlackJobStart): Promise<void> {
  const projects = worktreeProjects()
  // The sidebar may still be loading; main asks again until it gets an answer.
  if (!projects.length) return
  const titles = resolveWorkStatuses(settings.workStatuses).map((s) => ({ id: s.id, title: s.title }))
  const place = await slackService.prepareJob(id, projects.map((p) => p.path), titles)
  const project = place && projects.find((p) => p.path === place.path)
  if (!project) return
  const isOk = await openBackgroundSession(project, {
    branch,
    base: place.base,
    title,
    paneStableId,
    promptFile,
    statusId: place.statusId,
    onWorktreeNode: (node) => {
      const isMoved = moveToSlackFolder(project, node)
      console.info(`[slack] job ${id} worktree ${isMoved ? 'in the Slack folder' : 'left where it was'}`)
    }
  })
  await slackService.jobOpened(id, isOk)
}
