// @vitest-environment happy-dom
import { beforeEach, describe, it, expect, vi } from 'vitest'

const state = vi.hoisted(() => ({ tree: [] as unknown[] }))
const createWorktreeInTerminal = vi.hoisted(() => vi.fn())
const slackService = vi.hoisted(() => ({ prepareJob: vi.fn(), jobOpened: vi.fn() }))
vi.mock('@views/state/spine', () => ({ state }))
vi.mock('@views/commands/commands', () => ({ createWorktreeInTerminal }))
vi.mock('@services', () => ({ slackService }))

const { onSlackJobStart } = await import('@views/terminal/slack-job')

const START = { id: 'job-1', branch: 'feat/a', title: 'fix it', paneStableId: 'pane-1', promptFile: '/state/p.txt' }
const project = (path: string, over = {}): unknown => ({ kind: 'project', id: path, name: path, path, children: [], supportWorktree: true, ...over })

beforeEach(() => {
  vi.clearAllMocks()
  state.tree = [project('/r/plain', { supportWorktree: false }), project('/r/web'), project('/r/ios', { supportWorktree: false, iosApp: true })]
  slackService.prepareJob.mockResolvedValue({ path: '/r/web', base: 'abc' })
  createWorktreeInTerminal.mockResolvedValue({ nodeId: 'n', existed: false })
})

describe('onSlackJobStart', () => {
  it('opens a new worktree behind the current terminal, with the prompt in a file', async () => {
    await onSlackJobStart(START)
    expect(slackService.prepareJob).toHaveBeenCalledWith('job-1', ['/r/web', '/r/ios'])
    const [opts] = createWorktreeInTerminal.mock.calls[0]
    expect(opts).toMatchObject({
      repoRoot: '/r/web',
      branch: 'feat/a',
      base: 'abc',
      placement: 'tab',
      title: 'fix it',
      claudePromptFile: '/state/p.txt',
      paneStableId: 'pane-1',
      isNewOnly: true
    })
    expect(opts.isBackground()).toBe(true)
    // Claude starts as the owner's settings say.
    expect(opts).not.toHaveProperty('isPlanMode')
    expect(opts).not.toHaveProperty('trailing')
    expect(slackService.jobOpened).toHaveBeenCalledWith('job-1', true)
  })

  it('opens nothing when main refuses, and waits while the sidebar is empty', async () => {
    slackService.prepareJob.mockResolvedValue(null)
    await onSlackJobStart(START)
    state.tree = []
    await onSlackJobStart(START)
    expect(slackService.prepareJob).toHaveBeenCalledTimes(1)
    expect(createWorktreeInTerminal).not.toHaveBeenCalled()
    expect(slackService.jobOpened).not.toHaveBeenCalled()
  })

  it('tells main when the worktree failed or was there already', async () => {
    createWorktreeInTerminal.mockResolvedValueOnce({ nodeId: null, existed: false })
    await onSlackJobStart(START)
    createWorktreeInTerminal.mockResolvedValueOnce({ nodeId: 'n', existed: true })
    await onSlackJobStart(START)
    createWorktreeInTerminal.mockRejectedValueOnce(new Error('x'))
    await onSlackJobStart(START)
    expect(slackService.jobOpened.mock.calls).toEqual([['job-1', false], ['job-1', false], ['job-1', false]])
  })
})
