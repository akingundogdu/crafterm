import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { dirname, join } from 'path'
import { gitBin } from '@core/services/exec/exec.service'
import type { SlackJobPlace, SlackJobReason, SlackJobRepo } from './slack.types'

const QUERY_TIMEOUT_MS = 10_000
const NETWORK_TIMEOUT_MS = 120_000
const BASE = 'main'
const GITHUB_URL =
  /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com(?:-[\w-]+)?[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i

// Git's output, or null when it failed. It never waits for a password.
function git(path: string, args: string[], timeout = QUERY_TIMEOUT_MS): Promise<string | null> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  return new Promise((resolve) => {
    execFile(gitBin(), ['-C', path, ...args], { timeout, env }, (error, stdout) => resolve(error ? null : stdout.trim()))
  })
}

// "Owner/name" of a GitHub address, or null. "github.com-work" is a host alias of ~/.ssh/config.
export function githubRepo(url: string): string | null {
  return GITHUB_URL.exec(url)?.[1] ?? null
}

// Whether the path is the main checkout of the repository: new worktrees are placed beside it.
async function isCheckoutOf(path: string, repo: SlackJobRepo): Promise<boolean> {
  const url = await git(path, ['config', '--get', 'remote.origin.url'])
  if (!url || githubRepo(url)?.toLowerCase() !== repo.toLowerCase()) return false
  if ((await git(path, ['rev-parse', '--show-prefix'])) !== '') return false
  const gitDir = await git(path, ['rev-parse', '--absolute-git-dir'])
  return !!gitDir && !gitDir.includes('/worktrees/')
}

// Finds the checkout of a job's repository among the sidebar's projects and makes sure that a
// new worktree can start there from the newest main. An existing branch or folder of that name
// is somebody's work: it is not reused.
export async function placeForJob(
  repo: SlackJobRepo,
  branch: string,
  projectPaths: string[]
): Promise<SlackJobPlace | SlackJobReason> {
  let path: string | null = null
  for (const candidate of projectPaths) {
    if (!(await isCheckoutOf(candidate, repo))) continue
    path = candidate
    break
  }
  if (!path) return 'unknown_repo'
  const remoteBase = `refs/remotes/origin/${BASE}`
  const fetched = await git(path, ['fetch', '--no-tags', 'origin', `+refs/heads/${BASE}:${remoteBase}`], NETWORK_TIMEOUT_MS)
  // The commit and not its name: a branch made from "origin/main" would follow it, and push there.
  const base = fetched === null ? null : await git(path, ['rev-parse', '--verify', `${remoteBase}^{commit}`])
  if (!base) return 'worktree_failed'
  const local = await git(path, ['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`, `refs/remotes/origin/${branch}`])
  const remote = await git(path, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], NETWORK_TIMEOUT_MS)
  // The same place as worktreePathFor in domain/worktree-command.ts, which main cannot import.
  const folder = join(dirname(path), 'worktrees', branch)
  if (local !== '' || remote !== '' || existsSync(folder)) return 'worktree_failed'
  return { path, base }
}
