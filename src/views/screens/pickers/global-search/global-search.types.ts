// Spotlight global-search types.

export interface GsEntry {
  source:
    | 'project'
    | 'feature'
    | 'pane'
    | 'page'
    | 'notebook'
    | 'bookmark'
    | 'plan'
    | 'account'
    | 'action'
    | 'pane-action'
  label: string
  detail?: string
  open: () => void
}
