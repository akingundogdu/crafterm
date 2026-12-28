import { spawnSync } from 'child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const SCRIPTS = join(process.cwd(), 'scripts')

let root = ''
let seed = ''
let clone = ''
let npmLog = ''

// Only the system tools and the npm stub, and nothing of the user's git config.
const env = () => ({
  PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
  HOME: root,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Spec',
  GIT_AUTHOR_EMAIL: 'spec@example.com',
  GIT_COMMITTER_NAME: 'Spec',
  GIT_COMMITTER_EMAIL: 'spec@example.com'
})

const git = (cwd: string, ...args: string[]): string => {
  const result = spawnSync('git', args, { cwd, env: env(), encoding: 'utf8', timeout: 10_000 })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

const commit = (repo: string, name: string, content: string): string => {
  writeFileSync(join(repo, name), content)
  git(repo, 'add', name)
  git(repo, 'commit', '-m', `change ${name}`)
  return git(repo, 'rev-parse', 'HEAD')
}

const publish = (name: string, content: string): string => {
  const sha = commit(seed, name, content)
  git(seed, 'push', 'origin', 'main')
  return sha
}

const head = () => git(clone, 'rev-parse', 'HEAD')
const read = (name: string) => readFileSync(join(clone, name), 'utf8')
const npmCalls = () => (existsSync(npmLog) ? readFileSync(npmLog, 'utf8').trim().split('\n') : [])

// With macOS's own bash 3.2, from another folder: the script finds its repo by itself.
const sync = () =>
  spawnSync('/bin/bash', [join(clone, 'scripts/deploy-sync.sh')], { cwd: root, env: env(), encoding: 'utf8', timeout: 20_000 })

const setLockTimes = (lock: number, marker: number | null) => {
  writeFileSync(join(clone, 'package-lock.json'), '{}')
  utimesSync(join(clone, 'package-lock.json'), lock, lock)
  if (marker === null) return
  mkdirSync(join(clone, 'node_modules'))
  writeFileSync(join(clone, 'node_modules/.package-lock.json'), '{}')
  utimesSync(join(clone, 'node_modules/.package-lock.json'), marker, marker)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'deploy-sync-'))
  seed = join(root, 'seed')
  clone = join(root, 'a clone')
  npmLog = join(root, 'npm.log')

  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'bin/npm'), `#!/bin/sh\necho "$@" >> '${npmLog}'\n`)
  chmodSync(join(root, 'bin/npm'), 0o755)

  git(root, 'init', '--bare', '-b', 'main', 'origin.git')
  git(root, 'init', '-b', 'main', 'seed')
  git(seed, 'remote', 'add', 'origin', join(root, 'origin.git'))
  mkdirSync(join(seed, 'scripts'))
  copyFileSync(join(SCRIPTS, 'deploy-sync.sh'), join(seed, 'scripts/deploy-sync.sh'))
  git(seed, 'add', 'scripts')
  commit(seed, 'notes.txt', 'notes\n')
  publish('app.txt', 'one\n')
  git(root, 'clone', join(root, 'origin.git'), clone)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('deploy-sync.sh: pull', () => {
  it('brings a clone that is behind to the new commit', () => {
    const latest = publish('app.txt', 'two\n')
    expect(head()).not.toBe(latest)
    expect(sync().status).toBe(0)
    expect(head()).toBe(latest)
    expect(read('app.txt')).toBe('two\n')
  })

  it('succeeds when the clone is already up to date', () => {
    const before = head()
    expect(sync().status).toBe(0)
    expect(head()).toBe(before)
  })

  it.each([
    ['a branch without upstream', ['checkout', '-b', 'work']],
    ['a detached HEAD', ['checkout', '--detach']]
  ])('leaves %s on its commit', (_name, checkout) => {
    git(clone, ...checkout)
    const before = head()
    publish('app.txt', 'two\n')
    const result = sync()
    expect(result.status).toBe(0)
    expect(result.stdout).toMatch(/nothing to pull/)
    expect(result.stderr).toBe('')
    expect(head()).toBe(before)
  })

  it('stops on a diverged branch and keeps its local commit', () => {
    publish('app.txt', 'two\n')
    const local = commit(clone, 'local.txt', 'local\n')
    setLockTimes(2_000, 1_000)
    const result = sync()
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/fast-forward/)
    expect(head()).toBe(local)
    expect(npmCalls()).toEqual([])
  })

  it('stops when the remote cannot be reached', () => {
    const before = head()
    git(clone, 'remote', 'set-url', 'origin', join(root, 'missing.git'))
    expect(sync().status).not.toBe(0)
    expect(head()).toBe(before)
  })

  it('stops when the upstream was deleted on the remote and pruned', () => {
    git(clone, 'checkout', '-b', 'work')
    git(clone, 'push', '-u', 'origin', 'work')
    git(seed, 'push', 'origin', '--delete', 'work')
    git(clone, 'fetch', '--prune')
    expect(git(clone, 'branch', '--remotes')).not.toContain('origin/work')
    const before = head()
    expect(sync().status).not.toBe(0)
    expect(head()).toBe(before)
  })

  it('stops when git cannot read the repo', () => {
    renameSync(join(clone, '.git'), join(clone, 'not-git'))
    const result = sync()
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/not a git repository/)
  })

  it('keeps an unrelated uncommitted change', () => {
    const latest = publish('app.txt', 'two\n')
    writeFileSync(join(clone, 'notes.txt'), 'edited\n')
    expect(sync().status).toBe(0)
    expect(head()).toBe(latest)
    expect(read('notes.txt')).toBe('edited\n')
  })

  it('stops when the pull would overwrite an uncommitted change, and keeps it', () => {
    const before = head()
    publish('app.txt', 'two\n')
    writeFileSync(join(clone, 'app.txt'), 'edited\n')
    const result = sync()
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/app\.txt/)
    expect(head()).toBe(before)
    expect(read('app.txt')).toBe('edited\n')
  })
})

describe('deploy-sync.sh: dependencies', () => {
  it.each([
    ['the lock file is newer than the installed one', 2_000, 1_000, ['ci']],
    ['nothing is installed', 2_000, null, ['ci']],
    ['the installed one is newer', 1_000, 2_000, []]
  ])('when %s', (_name, lock, marker, calls) => {
    setLockTimes(lock, marker)
    expect(sync().status).toBe(0)
    expect(npmCalls()).toEqual(calls)
  })
})

// Read only: running deploy.sh would replace the installed app.
describe('deploy.sh', () => {
  it('syncs and starts over before it builds', () => {
    const lines = readFileSync(join(SCRIPTS, 'deploy.sh'), 'utf8').split('\n')
    const at = (line: RegExp) => lines.findIndex((text) => line.test(text))
    const guard = at(/^if \[\[ "\$\{1:-\}" != "--synced" \]\]; then$/)
    const syncing = at(/^\s*bash scripts\/deploy-sync\.sh$/)
    const restart = at(/^\s*exec bash scripts\/deploy\.sh --synced$/)
    const build = at(/^npm run build$/)
    expect(guard).toBeGreaterThan(-1)
    expect(syncing).toBeGreaterThan(guard)
    expect(restart).toBeGreaterThan(syncing)
    expect(build).toBeGreaterThan(restart)
  })
})
