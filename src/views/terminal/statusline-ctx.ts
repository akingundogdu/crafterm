import type { StatuslineSnapshot } from '@services/statusline/statusline.types'
import { statuslineClient } from '@services/statusline/statusline.client'
import { UITexts } from '@texts'
import type { SavedNode } from '@repositories/state.types'
import type { TabNode } from '@views/types/types'
import { state, panes, requestSidebar } from '@views/state/spine'
import { allTabs, dormantRoots, isTabUnloaded, panesInLayout } from '@views/tree/tree'

// Context-window usage of each Claude pane, read from the statusline bridge's per-pane
// files in main. The map is the renderer's copy; refreshStatuslineCtx() keeps it current.

export type CtxTone = 'ok' | 'warn' | 'high'

// One Claude pane of a tab: its stable id, the title shown in the tooltip and the git
// branch (only known for a loaded pane; a dormant pane has none saved).
export interface ClaudePaneRef {
  stableId: string
  title: string
  branch: string | null
}

export interface CtxSummary {
  percent: number // highest context usage among the tab's Claude panes
  tone: CtxTone
  dim: boolean // the tab is unloaded, or the reading is stale: the value is the last known one
  title: string // multi-line tooltip, one block per Claude pane
}

const statuslineSnapshots = new Map<string, StatuslineSnapshot>()
// Dormant pane ids already requested once. A dormant pane is not running Claude, so its
// file does not change; asking again every tick would only repeat the same empty answer.
const dormantRequested = new Set<string>()

// A reading older than this is shown dimmed: Claude rewrites the statusline file while
// the session is in use, so an old file usually means Claude was left or exited.
export const CTX_STALE_MS = 30 * 60 * 1000

export function ctxTone(percent: number): CtxTone {
  if (percent >= 80) return 'high'
  if (percent >= 50) return 'warn'
  return 'ok'
}

// Tooltip lines for one Claude pane. Null fields are skipped.
export function paneCtxLines(pane: ClaudePaneRef, snap: StatuslineSnapshot | undefined): string[] {
  const copy = UITexts.Sidebar.contextUsage
  const lines = [pane.title]
  if (pane.branch) lines.push(`${copy.branch}: ${pane.branch}`)
  if (!snap) return lines
  const modelEffort = [snap.model, snap.effort].filter((v): v is string => !!v).join(' · ')
  if (modelEffort) lines.push(modelEffort)
  if (snap.contextPercent !== null) lines.push(`${copy.context} ${snap.contextPercent}%`)
  if (snap.cwd) lines.push(`${copy.path}: ${snap.cwd}`)
  if (snap.repo) lines.push(`${copy.repo}: ${snap.repo}`)
  if (snap.pr) {
    const detail = [snap.pr.kind, snap.pr.reviewState].filter((v): v is string => !!v).join(', ')
    lines.push(`${copy.pr} #${snap.pr.number}${detail ? ` (${detail})` : ''}`)
  }
  if (snap.thinking !== null) lines.push(snap.thinking ? copy.thinkingOn : copy.thinkingOff)
  if (snap.cacheWarm !== null) {
    const hit = snap.cacheHitRatio === null ? '' : `, ${copy.cacheHit} ${Math.round(snap.cacheHitRatio * 100)}%`
    lines.push(`${snap.cacheWarm ? copy.cacheWarm : copy.cacheCold}${hit}`)
  }
  return lines
}

// Badge summary for a tab. Null when no Claude pane has a context reading. The badge
// shows the highest reading; the tooltip lists every Claude pane of the tab. With `now`,
// a reading older than CTX_STALE_MS is dimmed like an unloaded tab's.
export function tabCtxSummary(
  refs: ClaudePaneRef[],
  unloaded: boolean,
  snapshots: ReadonlyMap<string, StatuslineSnapshot>,
  now?: number
): CtxSummary | null {
  const readings = refs.flatMap((pane) => {
    const snap = snapshots.get(pane.stableId)
    return snap && snap.contextPercent !== null ? [{ snap, percent: snap.contextPercent }] : []
  })
  if (!readings.length) return null
  const top = readings.reduce((best, cur) => (cur.percent > best.percent ? cur : best))
  const title = refs.map((pane) => paneCtxLines(pane, snapshots.get(pane.stableId)).join('\n')).join('\n\n')
  const stale = now !== undefined && now - top.snap.updatedAt > CTX_STALE_MS
  return { percent: top.percent, tone: ctxTone(top.percent), dim: unloaded || stale, title }
}

// The " · N%" suffix for a Claude pane's detail sub-row, or '' when it has no reading.
export function paneCtxSuffix(stableId: string): string {
  const percent = statuslineSnapshots.get(stableId)?.contextPercent
  return percent === undefined || percent === null ? '' : ` · ${percent}%`
}

// Claude panes of a tab, over all of its pages: live panes of a loaded page, the
// saved layout of an unloaded one.
export function claudeRefsOfTab(tab: TabNode): ClaudePaneRef[] {
  return tab.pages.flatMap((page): ClaudePaneRef[] => {
    if (!page.unloaded) {
      return panesInLayout(page.root).flatMap((id) => {
        const pane = panes.get(id)
        return pane && pane.claude && pane.stableId
          ? [{ stableId: pane.stableId, title: pane.title || 'terminal', branch: pane.branch }]
          : []
      })
    }
    return savedClaudeLeaves(page.dormantRoot).map((leaf) => ({
      stableId: leaf.stableId,
      title: leaf.title || 'terminal',
      branch: null
    }))
  })
}

// Glue for the sidebar: the badge summary of one tab from the live map.
export function tabCtxOf(tab: TabNode): CtxSummary | null {
  return tabCtxSummary(claudeRefsOfTab(tab), isTabUnloaded(tab), statuslineSnapshots, Date.now())
}

// Pulls the statusline file of every Claude pane once per poll tick. Loaded Claude panes
// are always read; dormant ones only until their first answer. The sidebar re-renders
// only when a file changed.
export async function refreshStatuslineCtx(): Promise<void> {
  const ids = new Set<string>()
  for (const pane of panes.values()) {
    if (pane.claude && pane.stableId) ids.add(pane.stableId)
  }
  for (const tab of allTabs(state.tree)) {
    for (const leaf of dormantRoots(tab).flatMap(savedClaudeLeaves)) {
      if (statuslineSnapshots.has(leaf.stableId) || dormantRequested.has(leaf.stableId)) continue
      dormantRequested.add(leaf.stableId)
      ids.add(leaf.stableId)
    }
  }
  if (!ids.size) return
  let fresh: Record<string, StatuslineSnapshot>
  try {
    fresh = await statuslineClient.read([...ids])
  } catch {
    return
  }
  let changed = false
  for (const id of ids) {
    const snap = fresh[id]
    const prev = statuslineSnapshots.get(id)
    if (snap) {
      if (prev?.updatedAt !== snap.updatedAt) {
        statuslineSnapshots.set(id, snap)
        changed = true
      }
    } else if (prev) {
      statuslineSnapshots.delete(id)
      changed = true
    }
  }
  if (changed) requestSidebar()
}

// A pane was closed for good: forget its reading and delete its statusline file.
export function forgetStatuslineCtx(stableId: string): void {
  statuslineClient.remove(stableId)
  if (statuslineSnapshots.delete(stableId)) requestSidebar()
}

function savedClaudeLeaves(root: SavedNode | undefined): { stableId: string; title: string | undefined }[] {
  if (!root) return []
  if (root.type === 'leaf') {
    return root.claude && root.stableId ? [{ stableId: root.stableId, title: root.title }] : []
  }
  return root.children.flatMap(savedClaudeLeaves)
}
