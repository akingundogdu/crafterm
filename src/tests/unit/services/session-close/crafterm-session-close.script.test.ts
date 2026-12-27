import { spawnSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { isRequest } from '@services/session-close/session-close.utils'

const SCRIPT = join(process.cwd(), 'src/resources/runtime/crafterm-session-close.sh')

let root = ''
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), 'session-close-sh-'))))
afterEach(() => rmSync(root, { recursive: true, force: true }))

// With macOS's own bash 3.2, and nothing of the terminal the specs run in.
const run = (env: Record<string, string>, args: string[] = []) =>
  spawnSync('/bin/bash', [SCRIPT, ...args], { env: { PATH: '/usr/bin:/bin', ...env }, encoding: 'utf8' })

describe('/crafterm-session-close', () => {
  const command = readFileSync(join(process.cwd(), 'src/resources/runtime/crafterm-session-close.md'), 'utf8')

  it('counts the commits of a merged pull request as delivered, and expects no push without a remote', () => {
    expect(command).toContain('gh pr view --json number,state,url,headRefOid')
    expect(command).toMatch(/`MERGED` and its `headRefOid` equals `git rev-parse HEAD`/)
    expect(command).toMatch(/without a remote .* nothing to push/)
  })
})

describe('crafterm-session-close.sh', () => {
  it('writes the request that Crafterm accepts, and nothing beside it', () => {
    const dir = join(root, 'a folder', 'session-close')
    expect(run({ CRAFTERM_PANE_ID: 'pane-1', CRAFTERM_SESSION_CLOSE_DIR: dir }).status).toBe(0)
    expect(readdirSync(dir)).toEqual(['pane-1'])
    expect(isRequest(readFileSync(join(dir, 'pane-1'), 'utf8'), Date.now())).toBe(true)
  })

  it('finds the folder beside the waiting folder', () => {
    expect(run({ CRAFTERM_PANE_ID: 'pane-1', CRAFTERM_WAITING_DIR: join(root, 'claude-waiting') }).status).toBe(0)
    expect(existsSync(join(root, 'session-close', 'pane-1'))).toBe(true)
  })

  it.each([
    ['outside of Crafterm', {}, [], /not a Crafterm terminal/],
    ['in a Crafterm without the folder', { CRAFTERM_PANE_ID: 'p' }, [], /update it first/],
    ['with a path as pane', { CRAFTERM_PANE_ID: '../p' }, [], /not valid/],
    ['with a hidden pane', { CRAFTERM_PANE_ID: '.p' }, [], /not valid/],
    ['with an argument', { CRAFTERM_PANE_ID: 'p' }, ['pane-2'], /no arguments/]
  ])('fails %s', (_name, env, args, message) => {
    const dir = join(root, 'session-close')
    const known = 'CRAFTERM_PANE_ID' in env && env.CRAFTERM_PANE_ID !== 'p' ? { CRAFTERM_SESSION_CLOSE_DIR: dir } : {}
    const result = run({ ...env, ...known }, args)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(message)
    expect(existsSync(dir)).toBe(false)
  })
})
