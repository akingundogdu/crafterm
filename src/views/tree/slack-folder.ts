import type { FolderNode, SidebarNode, WorktreeNode } from '@views/types/types'

// The folder that Crafterm keeps for the sessions of a project that were started from Slack. It
// carries the project's id, so it is still found after the user renamed or moved it. A folder
// that the user named "Slack" has no such mark and is left alone.
export const SLACK_FOLDER_NAME = 'Slack'

type SlackFolder = FolderNode & { slackProjectId: string }

const childrenOf = (node: SidebarNode): SidebarNode[] => ('children' in node ? node.children : [])

function isSlackFolder(node: SidebarNode): node is SlackFolder {
  return node.kind === 'folder' && !!node.slackProjectId
}

export function findSlackFolder(tree: SidebarNode[], projectId: string): FolderNode | null {
  for (const node of tree) {
    if (isSlackFolder(node) && node.slackProjectId === projectId) return node
    const found = findSlackFolder(childrenOf(node), projectId)
    if (found) return found
  }
  return null
}

// How many folders deep a folder lies, itself included. A project starts the count again:
// depthOfFolder does not look into projects.
export function folderLevel(tree: SidebarNode[], id: string, level = 1): number {
  for (const node of tree) {
    if (node.id === id) return level
    const found = folderLevel(childrenOf(node), id, node.kind === 'project' ? 1 : level + 1)
    if (found) return found
  }
  return 0
}

// The project that a node belongs to by the Slack folder around it, the innermost one first.
export function slackProjectIdOf(tree: SidebarNode[], id: string): string | null {
  const find = (nodes: SidebarNode[], projectId: string | null): string | null | undefined => {
    for (const node of nodes) {
      if (node.id === id) return projectId
      const found = find(childrenOf(node), isSlackFolder(node) ? node.slackProjectId : projectId)
      if (found !== undefined) return found
    }
    return undefined
  }
  return find(tree, null) ?? null
}

// The worktrees in a folder, also those in folders the user made within it.
export function worktreesIn(folder: FolderNode): WorktreeNode[] {
  return folder.children.flatMap((node) => {
    if (node.kind === 'worktree') return [node]
    return node.kind === 'folder' ? worktreesIn(node) : []
  })
}

// Takes the worktrees out of a folder and returns them.
export function takeWorktrees(folder: FolderNode): WorktreeNode[] {
  const taken = worktreesIn(folder)
  const clear = (parent: FolderNode): void => {
    parent.children = parent.children.filter((node) => node.kind !== 'worktree')
    for (const node of parent.children) if (node.kind === 'folder') clear(node)
  }
  clear(folder)
  return taken
}
