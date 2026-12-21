// Left sidebar (terminal/notebook tree) + tab strips + context menus UI copy.
export const Sidebar = {
  cancel: 'Cancel',
  save: 'Save',
  showDetails: 'Show details',
  hideDetails: 'Hide details',
  stopProcess: 'Stop process',
  newWorktreeTitle: 'New worktree',
  pinnedTitle: 'pinned',
  poppedOutTitle: 'Open in a separate window',
  dockBackTitle: 'Bring back to Crafterm',
  commandPlaceholder: 'command',
  showActiveItems: 'Show active items',
  showArchivedItems: 'Show archived items',
  groupWorkspace: 'Group / workspace',
  // Claude context-usage badge (statusline bridge): tooltip and detail-row copy.
  contextUsage: {
    context: 'Context',
    branch: 'Branch',
    path: 'Path',
    repo: 'Repo',
    pr: 'PR',
    thinkingOn: 'Thinking on',
    thinkingOff: 'Thinking off',
    cacheWarm: 'Cache warm',
    cacheCold: 'Cache cold',
    cacheHit: 'hit',
    unknown: 'unknown'
  },
  unload: {
    title: 'Unload terminal?',
    message: 'Processes in this terminal will be stopped. The layout is kept and reloads when you click it.',
    confirm: 'Unload'
  },
  sections: {
    pinned: 'Pinned',
    free: 'Free',
    testing: 'Testing',
    review: 'Review',
    inProgress: 'In progress'
  },
  tabs: {
    terminal: 'Terminal',
    notebook: 'Notebook',
    database: 'Database',
    docker: 'Docker',
    accounts: 'Accounts',
    alerts: 'Alerts',
    reminders: 'Reminders',
    files: 'Files',
    time: 'Time',
    pr: 'PR',
    bookmarks: 'Bookmarks'
  },
  menu: {
    restoreSession: 'Restore session',
    newClaudeTerminal: 'New Claude terminal',
    rename: 'Rename',
    autoName: 'Auto-name',
    closeTab: 'Close tab',
    unloadTerminal: 'Unload terminal',
    newTerminalHere: 'New terminal here',
    newClaudeTerminalHere: 'New Claude terminal here',
    runInBackground: 'Run in background…',
    command: 'Command',
    revealInFinder: 'Reveal in Finder',
    deleteWorktree: 'Delete worktree',
    newWorktree: 'New worktree…',
    newSubfolder: 'New subfolder',
    runApplications: 'Run applications…',
    runCommand: 'Run command…',
    newFeature: 'New feature…',
    setGroup: 'Set group…',
    folderSettings: 'Folder settings…',
    deleteFolder: 'Delete folder'
  }
} as const
