import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { slackJobsDir } from '@core/services/paths/paths.service'

// The prompt files of the sessions being started for jobs from Slack. Only this user can read
// them, and each is gone once Claude has it.
const nameFor = (paneStableId: string): string => `${paneStableId}.txt`

export function writePrompt(paneStableId: string, prompt: string): string {
  const dir = slackJobsDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700) // the mode above is for a new folder only
  const path = join(dir, nameFor(paneStableId))
  // Never into a file, or through a link, that somebody else put there.
  writeFileSync(path, prompt, { mode: 0o600, flag: 'wx' })
  return path
}

export function removePrompt(paneStableId: string): void {
  remove(nameFor(paneStableId))
}

// Removes what a crash left behind.
export function removeOtherPrompts(paneStableIds: string[]): void {
  const kept = new Set(paneStableIds.map(nameFor))
  let names: string[] = []
  try {
    names = readdirSync(slackJobsDir())
  } catch {
    return // no job was ever started here
  }
  for (const name of names) if (name.endsWith('.txt') && !kept.has(name)) remove(name)
}

function remove(name: string): void {
  try {
    rmSync(join(slackJobsDir(), name), { force: true })
  } catch {
    console.warn('[slack] job prompt not removed')
  }
}
