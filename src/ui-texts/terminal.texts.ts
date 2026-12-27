export const Terminal = {
  copyFullPath: 'Copy full path',
  dailyTicket: 'Daily ticket — click for details',
  paneOptions: 'Pane options',
  popOut: 'Pop out to window',
  pmTicket: (key: string, release: string | null) => `PM ticket ${key}${release ? ` · release ${release}` : ''}`,
  sessionClose: {
    group: 'Session',
    keptDone: (status: string) =>
      `Marked as "${status}", but not unloaded: another terminal of this tab is still in use.`,
    kept: 'Not unloaded: another terminal of this tab is still in use.'
  }
} as const
