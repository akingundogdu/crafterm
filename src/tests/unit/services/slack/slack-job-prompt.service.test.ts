import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { removeOtherPrompts, removePrompt, writePrompt } from '@services/slack/slack-job-prompt.service'

let dir = ''
let jobs = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'slack-prompt-'))
  jobs = join(dir, 'slack-jobs')
  vi.stubEnv('CRAFTERM_STATE_DIR', dir)
})
afterEach(() => vi.unstubAllEnvs())

describe('prompt files', () => {
  it('can be read by this user only, also in a folder that was open before', () => {
    mkdirSync(jobs)
    chmodSync(jobs, 0o755)
    const path = writePrompt('p1', 'the task')
    expect(readFileSync(path, 'utf8')).toBe('the task')
    expect([statSync(path).mode & 0o777, statSync(jobs).mode & 0o777]).toEqual([0o600, 0o700])
    removePrompt('p1')
    expect(existsSync(path)).toBe(false)
  })

  it('are never written into something that is there already', () => {
    mkdirSync(jobs)
    const target = join(dir, 'target')
    writeFileSync(target, 'mine')
    symlinkSync(target, join(jobs, 'p1.txt'))
    expect(() => writePrompt('p1', 'x')).toThrow()
    expect(readFileSync(target, 'utf8')).toBe('mine')
  })

  it('of another folder are left alone, and the other way round', () => {
    const other = join(dir, 'work-links')
    writePrompt('p1', 'slack')
    expect(writePrompt('p1', 'link', other)).toBe(join(other, 'p1.txt'))
    removePrompt('p1')
    expect([readdirSync(jobs), readdirSync(other)]).toEqual([[], ['p1.txt']])
    removeOtherPrompts([], other)
    expect(readdirSync(other)).toEqual([])
  })

  it('are removed at the start when they belong to no job', () => {
    removeOtherPrompts([])
    writePrompt('kept', 'x')
    writePrompt('left', 'x')
    writeFileSync(join(jobs, 'other.md'), 'x')
    removeOtherPrompts(['kept'])
    expect(readdirSync(jobs).sort()).toEqual(['kept.txt', 'other.md'])
  })
})
