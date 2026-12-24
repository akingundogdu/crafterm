// Where the ticket's terminal runs: in the project itself, or in a fresh worktree
// branched off the selected base and named after the issue key.
export type ComposerMode = 'local' | 'worktree'

// What a "/" entry does when picked: switch the project, the plan/build mode, the
// run mode, toggle one of the ticket's labels, set the terminal's work status, or
// toggle one of the PianoPal PM ticket choices.
export type SlashKind =
  | 'project'
  | 'plan'
  | 'build'
  | 'local'
  | 'worktree'
  | 'label'
  | 'status'
  | 'create-pm-ticket'
  | 'pm-ticket'

export interface SlashItem {
  id: string
  kind: SlashKind
  // What the user types after the "/" — the project name, the label or status name,
  // or the command word.
  label: string
  // Secondary line: the project path, or what the command switches to.
  detail: string
  projectId?: string
  labelId?: string
  // Status entries only: the configured work status this entry sets.
  statusId?: string
  // Label, status and PM toggle entries: whether it is currently on, so the menu
  // can mark it and picking it reads as a toggle.
  isOn?: boolean
}
