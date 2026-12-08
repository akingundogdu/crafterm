// Tab pages: the page strip above the panes, the empty-page panel, and the page
// actions in menus.
export const Pages = {
  strip: {
    label: 'Pages',
    add: '+',
    addTitle: 'New page (⌥⌘N)',
    unloaded: 'Not loaded — click to load',
    waiting: 'A Claude session here is waiting for you',
    working: 'A Claude session here is working'
  },
  empty: {
    title: 'Empty page',
    hint: 'Open a terminal on this page.',
    terminal: 'Terminal',
    claude: 'Claude terminal',
    resumeClaude: 'Resume Claude session'
  },
  menu: {
    rename: 'Rename page',
    unload: 'Unload page',
    close: 'Close page',
    newPage: 'Open in new page'
  },
  rename: {
    title: 'Rename page',
    label: 'Page name',
    confirm: 'Rename'
  },
  unload: {
    title: 'Unload page?',
    message: 'Processes on this page will be stopped. The layout is kept and reloads when you open the page.',
    confirm: 'Unload'
  },
  close: {
    title: 'Close page?',
    message: 'The terminals on this page will be closed and their processes stopped. This cannot be undone.',
    confirm: 'Close page'
  }
} as const
