import type { StatuslineSnapshot } from './statusline.types'

// Pure parser for the statusline JSON. Every field is optional and type-checked on
// its own, so a missing or malformed field becomes null instead of failing the rest.
// Returns null only when the input is not a JSON object at all.

type Json = Record<string, unknown>

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function bool(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null
}

export function parseStatusline(raw: unknown, updatedAt: number): StatuslineSnapshot | null {
  if (!isObject(raw)) return null
  const model = isObject(raw.model) ? str(raw.model.display_name) : null
  const effort = isObject(raw.effort) ? str(raw.effort.level) : null
  const contextWindow = isObject(raw.context_window) ? num(raw.context_window.used_percentage) : null
  const workspace = isObject(raw.workspace) ? raw.workspace : null
  const cwd = str(raw.cwd) ?? (workspace ? str(workspace.current_dir) : null)
  const repoObj = workspace && isObject(workspace.repo) ? workspace.repo : null
  const owner = repoObj ? str(repoObj.owner) : null
  const name = repoObj ? str(repoObj.name) : null
  const repo = owner && name ? `${owner}/${name}` : null
  const prObj = isObject(raw.pr) ? raw.pr : null
  const prNumber = prObj ? num(prObj.number) : null
  const pr =
    prObj && prNumber !== null
      ? { number: prNumber, kind: str(prObj.kind), reviewState: str(prObj.review_state) }
      : null
  const thinking = isObject(raw.thinking) ? bool(raw.thinking.enabled) : null
  const cache = isObject(raw.prompt_cache) ? raw.prompt_cache : null
  return {
    model,
    effort,
    contextPercent: contextWindow === null ? null : Math.round(Math.min(100, Math.max(0, contextWindow))),
    cwd,
    repo,
    pr,
    thinking,
    cacheWarm: cache ? bool(cache.warm) : null,
    cacheHitRatio: cache ? num(cache.hit_ratio) : null,
    updatedAt
  }
}
