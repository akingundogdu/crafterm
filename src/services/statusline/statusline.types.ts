// What the sidebar reads per Claude pane from the statusline JSON Claude Code passes
// to the statusline command. Every field is nullable: Claude may omit any of them.
export interface StatuslineSnapshot {
  model: string | null
  effort: string | null
  contextPercent: number | null
  cwd: string | null
  repo: string | null // "owner/name"
  pr: { number: number; kind: string | null; reviewState: string | null } | null
  thinking: boolean | null
  cacheWarm: boolean | null
  cacheHitRatio: number | null
  updatedAt: number // mtime of the pane's statusline file (ms)
}

export interface StatuslineStatus {
  installed: boolean
  previousCommand: string | null
}

export interface StatuslineResult {
  ok: boolean
  error?: string
}
