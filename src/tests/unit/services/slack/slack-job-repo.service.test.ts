import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, it, expect } from 'vitest'
import { githubRepo, placeForJob } from '@services/slack/slack-job-repo.service'

const REPO = 'Musicpal-Inc/pianopal'
let dir = ''
let main = ''
let writer = ''

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']
  return execFileSync('git', [...identity, '-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
}

const commit = (cwd: string): string => {
  git(cwd, 'commit', '--allow-empty', '-m', 'x')
  return git(cwd, 'rev-parse', 'HEAD')
}

// A real origin, reached through the GitHub address that the checkout has.
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'slack-job-repo-')))
  const origin = join(dir, 'origin.git')
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' })
  writer = join(dir, 'writer')
  execFileSync('git', ['clone', origin, writer], { stdio: 'pipe' })
  git(writer, 'checkout', '-B', 'main')
  commit(writer)
  git(writer, 'push', 'origin', 'main')
  main = join(dir, 'app', 'pianopal')
  execFileSync('git', ['clone', origin, main], { stdio: 'pipe' })
  git(main, 'config', 'remote.origin.url', `git@github.com:${REPO}.git`)
  git(main, 'config', `url.${origin}.insteadOf`, `git@github.com:${REPO}.git`)
})

describe('placeForJob', () => {
  it('starts from the newest main of origin, whatever is checked out here', async () => {
    const newest = commit(writer)
    git(writer, 'push', 'origin', 'main')
    expect(await placeForJob(REPO, 'feat/a', ['/nowhere', writer, main])).toEqual({ path: main, base: newest })
    expect(git(main, 'rev-parse', 'HEAD')).not.toBe(newest)
    expect(existsSync(join(dir, 'app', 'worktrees'))).toBe(false)
  })

  it('finds no checkout for another repo, a folder inside, or a linked worktree', async () => {
    const inside = join(main, 'apps')
    mkdirSync(inside)
    const linked = join(dir, 'linked')
    git(main, 'worktree', 'add', linked, '-b', 'linked')
    expect(await placeForJob(REPO, 'feat/a', [inside, linked, writer])).toBe('unknown_repo')
    expect(await placeForJob('Musicpal-Inc/pianopal-swift', 'feat/a', [main])).toBe('unknown_repo')
  })

  it('does not reuse a local branch, a remote branch or a folder', async () => {
    git(main, 'branch', 'feat/local')
    expect(await placeForJob(REPO, 'feat/local', [main])).toBe('worktree_failed')
    git(writer, 'push', 'origin', 'main:feat/remote')
    expect(await placeForJob(REPO, 'feat/remote', [main])).toBe('worktree_failed')
    mkdirSync(join(dir, 'app', 'worktrees', 'feat', 'folder'), { recursive: true })
    expect(await placeForJob(REPO, 'feat/folder', [main])).toBe('worktree_failed')
  })

  it('does not start from an old main when origin cannot be reached', async () => {
    git(main, 'config', '--remove-section', `url.${join(dir, 'origin.git')}`)
    git(main, 'config', 'url./nowhere.insteadOf', `git@github.com:${REPO}.git`)
    expect(await placeForJob(REPO, 'feat/a', [main])).toBe('worktree_failed')
  })
})

describe('githubRepo', () => {
  it.each([
    ['git@github.com:Musicpal-Inc/pianopal.git'],
    ['git@github.com-work:Musicpal-Inc/pianopal'],
    ['ssh://git@github.com/Musicpal-Inc/pianopal.git'],
    ['https://github.com/Musicpal-Inc/pianopal/']
  ])('reads %s', (url) => {
    expect(githubRepo(url)).toBe(REPO)
  })

  it.each([['https://evil.com/Musicpal-Inc/pianopal'], ['git@github.com.evil.com:Musicpal-Inc/pianopal'], ['/tmp/Musicpal-Inc/pianopal']])(
    'does not take %s for GitHub',
    (url) => {
      expect(githubRepo(url)).toBeNull()
    }
  )
})
