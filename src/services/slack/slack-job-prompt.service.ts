import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { slackJobsDir } from '@core/services/paths/paths.service'

// The prompt files of the sessions being started for jobs from Slack, or in another folder for
// links from the browser. Only this user can read them, and each is gone once Claude has it.
const nameFor = (paneStableId: string): string => `${paneStableId}.txt`

export function writePrompt(paneStableId: string, prompt: string, dir = slackJobsDir()): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700) // the mode above is for a new folder only
  const path = join(dir, nameFor(paneStableId))
  // Never into a file, or through a link, that somebody else put there.
  writeFileSync(path, prompt, { mode: 0o600, flag: 'wx' })
  return path
}

export function removePrompt(paneStableId: string, dir = slackJobsDir()): void {
  remove(join(dir, nameFor(paneStableId)))
}

// Removes what a crash left behind.
export function removeOtherPrompts(paneStableIds: string[], dir = slackJobsDir()): void {
  const kept = new Set(paneStableIds.map(nameFor))
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return // no job was ever started here
  }
  for (const name of names) if (name.endsWith('.txt') && !kept.has(name)) remove(join(dir, name))
}

function remove(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch {
    console.warn('[job-prompt] file not removed')
  }
}
