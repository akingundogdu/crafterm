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

// Whether a node lies in the Slack folder of any project.
export function isInSlackFolder(tree: SidebarNode[], id: string): boolean {
  const find = (nodes: SidebarNode[], isInside: boolean): boolean | undefined => {
    for (const node of nodes) {
      if (node.id === id) return isInside
      const found = find(childrenOf(node), isInside || isSlackFolder(node))
      if (found !== undefined) return found
    }
    return undefined
  }
  return find(tree, false) ?? false
}

// The worktrees that carry the project's id, wherever the user moved them.
export function markedWorktrees(tree: SidebarNode[], projectId: string): WorktreeNode[] {
  return tree.flatMap((node) => {
    if (node.kind === 'worktree' && node.slackProjectId === projectId) return [node]
    return markedWorktrees(childrenOf(node), projectId)
  })
}

// The worktrees in a Slack folder, also those in folders the user made within it, but not those in
// the Slack folder of another project. The user may have put any worktree there, so one of them
// belongs to the folder's project only when its own mark says so.
export function worktreesIn(folder: FolderNode): WorktreeNode[] {
  return folder.children.flatMap((node) => {
    if (node.kind === 'worktree') return [node]
    return node.kind === 'folder' && !isSlackFolder(node) ? worktreesIn(node) : []
  })
}

// Takes the project's own worktrees out of its Slack folder and returns them.
export function takeWorktrees(folder: FolderNode): WorktreeNode[] {
  const taken = worktreesIn(folder).filter((node) => node.slackProjectId === folder.slackProjectId)
  const clear = (parent: FolderNode): void => {
    parent.children = parent.children.filter((node) => node.kind !== 'worktree' || !taken.includes(node))
    for (const node of parent.children) if (node.kind === 'folder') clear(node)
  }
  clear(folder)
  return taken
}
