// High-level command action types.

// Git quick-actions available from the pane ⋯ menu.
export type GitAction = 'pull' | 'commitPush' | 'commitPushPr' | 'stash' | 'branchPr'

// How a new terminal tab comes up, for a caller that has prepared it in advance.
export interface TabLaunch {
  // The pane's stable id, when something was already stored under it. Absent = a new one.
  paneStableId?: string
  // Asked right before the tab would be activated: true opens it without activating or
  // focusing it, so the user stays where they are.
  isBackground?: () => boolean
  // The tab is in the sidebar and its command is on the way.
  onOpened?: (opened: OpenedTab) => void
}

export interface OpenedTab {
  tabId: string
  paneId: string
  isBackground: boolean
}

// Drag & drop placement relative to a target sidebar node.
export type DropMode = 'before' | 'after' | 'into'
