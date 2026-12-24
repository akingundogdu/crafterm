export const Terminal = {
  copyFullPath: 'Copy full path',
  dailyTicket: 'Daily ticket — click for details',
  paneOptions: 'Pane options',
  popOut: 'Pop out to window',
  pmTicket: (key: string, release: string | null) => `PM ticket ${key}${release ? ` · release ${release}` : ''}`
} as const
