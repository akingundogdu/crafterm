// What becomes of a tab whose session asked to be closed. 'keep' marks it as done and leaves its
// terminals running, because another one of them has work; 'drop' leaves everything as it is.
export type SessionCloseDecision = 'unload' | 'keep' | 'drop'

// What the window knows of the tab when it asks for that decision.
export interface SessionCloseTab {
  paneStableId: string
  otherPaneIds: string[] // stable ids of the tab's other terminals
  hasOpenWork: boolean // something that only the window sees: unsaved edits, a process view
}
