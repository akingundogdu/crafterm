// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { Pane } from '@views/types/types'

// The real tab launch: which pane id it uses, whether it takes the focus, and that the
// command is typed into the new pane either way.
const input = vi.fn()
const listWorktrees = vi.fn()
const createPane = vi.fn()
const focus = vi.fn()
const showWorktreeProgress = vi.fn()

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
vi.mock('@services/worktrees', () => ({ findWorktreeNodeByPath: () => null }))
vi.mock('@views/screens/db-pane/db-pane', () => ({}))
vi.mock('@views/screens/diff-pane/diff-pane', () => ({}))
vi.mock('@views/screens/file-pane/file-pane', () => ({}))
vi.mock('@views/screens/code-pane/code-pane', () => ({}))

const { state, panes, hooks } = await import('@views/state/state')
const { openClaudeWithPrompt, createWorktreeInTerminal } = await import('@views/commands/commands')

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
      panes.set('new-pane', { id: 'new-pane', stableId: opts.stableId ?? 'random', term: { focus }, htitle: {} } as unknown as Pane)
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

  it('shows the overlay for one in front', async () => {
    await worktree(false)
    expect(showWorktreeProgress).toHaveBeenCalledTimes(1)
    expect(state.activePaneId).toBe('new-pane')
  })
})
