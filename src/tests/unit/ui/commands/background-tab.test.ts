// @vitest-environment happy-dom
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { makeFolder, makeProject } from '@views/tree/tree'
import type { Pane, WorktreeNode } from '@views/types/types'

// The real tab launch: which pane id it uses, whether it takes the focus, and that the
// command is typed into the new pane either way.
const input = vi.fn()
const listWorktrees = vi.fn()
const createPane = vi.fn()
const focus = vi.fn()
const showWorktreeProgress = vi.fn()
const worktreeNodeForBranch = vi.fn()
const returnSlackWorktrees = vi.fn()

vi.mock('@services', () => ({
  terminalService: { input: (...args: unknown[]) => input(...args) },
  gitService: { listWorktrees: (...args: unknown[]) => listWorktrees(...args) },
  storeService: { save: () => {} },
  fsService: {},
  paneService: {}
}))
vi.mock('@views/pane/pane', () => ({
  createPane: (...args: unknown[]) => createPane(...args),
  refreshPaneDailyTask: () => {}
}))
vi.mock('@views/components/worktree-progress/worktree-progress', () => ({
  showWorktreeProgress: (...args: unknown[]) => showWorktreeProgress(...args)
}))
vi.mock('@views/screens/ios-worktree/ios-worktree', () => ({ iosWorktreeEnvFor: async () => null }))
vi.mock('@services/worktrees', () => ({
  findWorktreeNodeByPath: () => null,
  worktreeNodeForBranch: (...args: unknown[]) => worktreeNodeForBranch(...args),
  returnSlackWorktrees: (folder: unknown) => returnSlackWorktrees(folder),
  reconcileWorktrees: async () => {}
}))
vi.mock('@views/screens/db-pane/db-pane', () => ({}))
vi.mock('@views/screens/diff-pane/diff-pane', () => ({}))
vi.mock('@views/screens/file-pane/file-pane', () => ({}))
vi.mock('@views/screens/code-pane/code-pane', () => ({}))

const { state, panes, hooks } = await import('@views/state/state')
const { openClaudeWithPrompt, createWorktreeInTerminal, deleteFolder } = await import('@views/commands/commands')

describe('launching a prepared tab', () => {
  const renderContent = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    hooks.renderContent = renderContent
    state.tree = []
    state.activeTabId = 'mine'
    state.selectedNodeId = 'mine'
    state.activePaneId = 'my-pane'
    createPane.mockImplementation(async (_cwd: string, opts: { stableId?: string }) => {
      panes.set('new-pane', { id: 'new-pane', stableId: opts.stableId ?? 'random', term: { focus, parser: { registerOscHandler: () => ({ dispose: () => {} }) } }, htitle: {} } as unknown as Pane)
      return 'new-pane'
    })
    showWorktreeProgress.mockReturnValue({ setStep: () => {}, markStep: () => {}, close: () => {} })
    listWorktrees.mockResolvedValue({
      root: '/repos/alpha',
      worktrees: [{ path: '/repos/worktrees/ALP-42', branch: 'ALP-42' }]
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    panes.clear()
  })

  const worktree = (isBackground: boolean, onOpened = vi.fn()) =>
    createWorktreeInTerminal({
      project: null,
      repoRoot: '/repos/alpha',
      branch: 'ALP-42',
      base: 'main',
      placement: 'tab',
      claudePrompt: 'do it',
      paneStableId: 'stable-1',
      isBackground: () => isBackground,
      onOpened
    })

  it('opens behind the active terminal, and still types the command into the new pane', async () => {
    const onOpened = vi.fn()
    const tabId = await openClaudeWithPrompt(null, '/repos/alpha', 'do it', 'title', undefined, false, {
      paneStableId: 'stable-1',
      isBackground: () => true,
      onOpened
    })

    expect(state.tree.map((node) => (node.kind === 'tab' ? node.id : ''))).toEqual([tabId])
    expect(state).toMatchObject({ activeTabId: 'mine', selectedNodeId: 'mine', activePaneId: 'my-pane' })
    expect(focus).not.toHaveBeenCalled()
    expect(renderContent).not.toHaveBeenCalled()
    expect(onOpened).toHaveBeenCalledWith({ tabId, paneId: 'new-pane', isBackground: true })
    vi.advanceTimersByTime(350)
    expect(input).toHaveBeenCalledWith('new-pane', expect.stringContaining("'do it'"))
    expect(input.mock.calls[0][1]).toContain('--session-id stable-1')
  })

  it('activates and focuses the tab otherwise', async () => {
    const tabId = await openClaudeWithPrompt(null, '/repos/alpha', 'do it', 'title')
    expect(state).toMatchObject({ activeTabId: tabId, activePaneId: 'new-pane' })
    expect(focus).toHaveBeenCalled()
  })

  it('shows no overlay for a worktree run in the background', async () => {
    const onOpened = vi.fn()
    await worktree(true, onOpened)
    expect(showWorktreeProgress).not.toHaveBeenCalled()
    expect(state.activeTabId).toBe('mine')
    expect(createPane.mock.calls[0][1]).toMatchObject({ stableId: 'stable-1' })
    expect(onOpened).toHaveBeenCalledTimes(1)
  })

  it('opens nothing for a new worktree whose branch has one already', async () => {
    const outcome = await createWorktreeInTerminal({
      project: null,
      repoRoot: '/repos/alpha',
      branch: 'ALP-42',
      base: 'main',
      placement: 'tab',
      claudePromptFile: '/state/p.txt',
      isBackground: () => true,
      isNewOnly: true
    })
    expect(outcome).toMatchObject({ existed: true, nodeId: null, paneId: null, tabId: null })
    expect(createPane).not.toHaveBeenCalled()
    expect(state.tree).toEqual([])
  })

  it('gives Claude the text of a prompt file unchanged, and the shell none of it', async () => {
    const dir = mkdtempSync(join(tmpdir(), "it's a prompt-"))
    const hostile = [
      "The task: ' '\\'' \" \\",
      '$(touch pwned) `touch pwned` ${HOME} $HOME',
      "'; touch pwned; '",
      '"; touch pwned; "',
      '-p --dangerously-skip-permissions',
      '!ls !! # x',
      '~ * ? [a] {a,b} | & ; < >',
      'claude --continue',
      'touch pwned',
      'x'.repeat(5000)
    ].join('\n')
    const promptFile = join(dir, 'p.txt')
    writeFileSync(promptFile, hostile)
    mkdirSync(join(dir, 'worktrees', 'feat', 'a'), { recursive: true })
    void createWorktreeInTerminal({
      project: null,
      repoRoot: join(dir, 'repo'),
      branch: 'feat/a',
      base: 'abc',
      placement: 'tab',
      claudePromptFile: promptFile,
      paneStableId: 'stable-1',
      isBackground: () => true,
      isNewOnly: true
    })
    await vi.advanceTimersByTimeAsync(350)
    const typed: string = input.mock.calls[0][1]
    expect(typed).not.toContain('pwned')
    expect(typed.length).toBeLessThan(1024)
    // Only the session id is added: the permission mode stays that of the owner's settings.
    expect(typed).toContain('claude --session-id stable-1 "$(/bin/cat ')
    expect(typed).not.toContain('permission')

    const script = `run-create-worktree() { : }\nclaude() { printf '%s\\0' "$@" > ${JSON.stringify(join(dir, 'args'))} }\n${typed.replace('\r', '\n')}`
    execFileSync('/bin/zsh', ['-f', '-c', script], { cwd: dir, stdio: 'pipe' })
    expect(readFileSync(join(dir, 'args'), 'utf8').split('\0')).toEqual(['--session-id', 'stable-1', hostile, ''])
    for (const place of [dir, join(dir, 'worktrees', 'feat', 'a')]) expect(existsSync(join(place, 'pwned'))).toBe(false)
  })

  it('hands over the node of a new worktree before its terminal moves there, without a selection', async () => {
    const project = makeProject('p1', 'alpha', '/repos/alpha')
    const node = { kind: 'worktree', id: 'w1', name: 'x', children: [], branch: 'feat/x', worktreePath: '/w/x', collapsed: false } as unknown as WorktreeNode
    const folder = makeFolder('f1', 'Slack')
    folder.collapsed = true
    project.children.push(folder)
    state.tree = [project]
    listWorktrees.mockResolvedValue({ root: '/repos/alpha', worktrees: [] })
    worktreeNodeForBranch.mockReturnValue(node)
    const { tabId } = await createWorktreeInTerminal({
      project,
      repoRoot: '/repos/alpha',
      branch: 'feat/x',
      base: 'main',
      placement: 'tab',
      parentFolderId: 'p1',
      isBackground: () => true,
      onWorktreeNode: (made) => {
        expect(made.children).toEqual([])
        folder.children.push(made)
      }
    })
    expect(project.children).toEqual([folder])
    expect(node.children.map((n) => n.id)).toEqual([tabId])
    expect(folder.collapsed).toBe(true)
    expect(state).toMatchObject({ activeTabId: 'mine', selectedNodeId: 'mine', activePaneId: 'my-pane' })
    expect(focus).not.toHaveBeenCalled()
  })

  it('has the worktrees of a Slack folder returned before it is deleted, and of no other folder', () => {
    const slackFolder = { ...makeFolder('f1', 'Slack'), slackProjectId: 'p1' }
    state.tree = [slackFolder, makeFolder('f2', 'Slack')]
    deleteFolder('f2')
    expect(returnSlackWorktrees).not.toHaveBeenCalled()
    deleteFolder('f1')
    expect(returnSlackWorktrees).toHaveBeenCalledWith(slackFolder)
    expect(state.tree).toEqual([])
  })

  it('shows the overlay for one in front', async () => {
    await worktree(false)
    expect(showWorktreeProgress).toHaveBeenCalledTimes(1)
    expect(state.activePaneId).toBe('new-pane')
  })
})
