import { flattenProjects } from '@views/catalog/catalog'
import { createWorktreeInTerminal, setTabWorkStatus, type CreateWorktreeOptions } from '@views/commands/commands'
import { settings, state } from '@views/state/spine'
import type { ProjectNode } from '@views/types/types'
import { findWorkStatus, resolveWorkStatuses } from '@views/work-status/work-status'
import { norm } from '@services/domain/worktree-path'

// The work status of a session for which none is named.
const DEFAULT_STATUS = 'progress'

export interface BackgroundSession extends Pick<CreateWorktreeOptions, 'branch' | 'base' | 'onWorktreeNode'> {
  title: string
  paneStableId: string
  promptFile: string
  statusId?: string
}

// The projects a session can be opened in. Without worktree support the new worktree would never
// show up in the sidebar.
export function worktreeProjects(): ProjectNode[] {
  return flattenProjects(state.tree).filter((p) => p.path && (p.supportWorktree || p.iosApp))
}

// Opens a session behind whatever the user is doing: a new worktree, its terminal, and Claude with
// the prompt from the file. False when there is no new worktree.
export async function openBackgroundSession(project: ProjectNode, session: BackgroundSession): Promise<boolean> {
  const { branch, base, title, paneStableId, promptFile, onWorktreeNode } = session
  const status = findWorkStatus(resolveWorkStatuses(settings.workStatuses), session.statusId ?? DEFAULT_STATUS)
  try {
    const { nodeId, existed } = await createWorktreeInTerminal({
      project,
      repoRoot: norm(project.path),
      branch,
      base,
      placement: 'tab',
      parentFolderId: project.id,
      title,
      titleLocked: true,
      claudePromptFile: promptFile,
      paneStableId,
      isBackground: () => true,
      isNewOnly: true,
      onWorktreeNode,
      // Not through changeTabWorkStatus: the action of a status may unload the new session.
      onOpened: ({ tabId }) => {
        if (status) setTabWorkStatus(tabId, status.id)
      }
    })
    return nodeId !== null && !existed
  } catch {
    return false // main tells the user, or the thread, that the worktree failed
  }
}
