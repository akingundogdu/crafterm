import { join } from 'path'

export function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
}

// Secrets only main reads (the Slack bot token). The generic secrets IPC refuses these ids, so
// the renderer can never ask for their value. macOS file names ignore case, so this does too.
export const MAIN_ONLY_SECRET_ID = 'crafterm-slack'

export function isMainOnlySecret(entryId: string): boolean {
  return safeName(entryId).toLowerCase() === MAIN_ONLY_SECRET_ID
}

export function secretFilePath(baseDir: string, entryId: string, key: string): string | null {
  const id = safeName(entryId)
  const k = safeName(key)
  if (!id || !k) return null
  return join(baseDir, id, k + '.bin')
}
