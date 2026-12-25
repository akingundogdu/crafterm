import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { DailyPlanTask, ProjectNode } from '@views/types/types'

const createWorktreeInTerminal = vi.fn()
const openClaudeWithPrompt = vi.fn()
const upsert = vi.fn()

const projects: ProjectNode[] = []

vi.mock('@views/state/spine', () => ({ state: { tree: [] } }))
vi.mock('@repositories', () => ({
  dailyTaskRepo: { getAll: () => [], upsert: (t: DailyPlanTask) => upsert(t) }
}))
vi.mock('@views/catalog/catalog', () => ({
  findProjectById: (_tree: unknown, id: string) => projects.find((p) => p.id === id) ?? null
}))
vi.mock('@views/commands/commands', () => ({
  openClaudeWithPrompt: (...args: unknown[]) => openClaudeWithPrompt(...args),
  createWorktreeInTerminal: (...args: unknown[]) => createWorktreeInTerminal(...args)
}))
vi.mock('@views/components/dialog/confirm', () => ({ promptConfirm: async () => true }))
vi.mock('@views/components/overlay/overlay', () => ({ createOverlay: () => ({}) }))
vi.mock('@views/screens/daily-plan/daily-plan.store', () => ({
  todayKey: () => '2026-07-13',
  tasksFor: () => [],
  assignIssueKey: (t: DailyPlanTask) => (t.projectId ? 'CRF-1' : null),
  worktreeBranchForTask: (_t: DailyPlanTask, key: string) => key,
  rangeStartKey: () => '2026-07-13',
  default: { setSelectedDate: () => {}, reload: () => {} }
}))
vi.mock('@views/screens/daily-plan/components/task-form.open', () => ({ openTaskForm: () => {} }))
vi.mock('@views/screens/daily-plan/components/tag-filter-popover', () => ({ openTagFilterPopover: () => {} }))
vi.mock('@views/screens/daily-plan/components/daily-compact', () => ({ renderDailyCompactView: () => {} }))
vi.mock('@views/screens/daily-plan/components/daily-compact.store', () => ({ default: { range: 'day' } }))
vi.mock('@views/screens/daily-plan/components/daily-plan-modal', () => ({ default: class {} }))

const { openTaskInTerminal } = await import('@views/screens/daily-plan/daily-plan.entry')

function task(): DailyPlanTask {
  return {
    id: 't1',
    title: 'add a settings screen',
    status: 'todo',
    priority: 'medium',
    date: '2026-07-13',
    order: 0,
    tagIds: [],
    projectId: 'p1',
    createdAt: 0,
    updatedAt: 0
  } as DailyPlanTask
}

describe('openTaskInTerminal — worktree run', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projects.length = 0
    projects.push({
      kind: 'project',
      id: 'p1',
      name: 'crafterm',
      path: '/repos/crafterm',
      issueKeyPrefix: 'CRF',
      children: []
    } as unknown as ProjectNode)
    // The shared flow reports the terminal being up; the ticket moves on that.
    createWorktreeInTerminal.mockImplementation(async (opts: { onTerminalOpened?: () => void }) => {
      opts.onTerminalOpened?.()
      return { worktreePath: '/repos/worktrees/CRF-1', nodeId: 'w1', paneId: 'pane1', existed: false }
    })
  })

  it('runs the ticket through the shared worktree flow, seeded with the Claude prompt', async () => {
    const t = task()

    await openTaskInTerminal(t, () => {}, true, { base: 'develop' })

    const opts = createWorktreeInTerminal.mock.calls[0][0]
    expect(opts).toMatchObject({
      project: projects[0],
      repoRoot: '/repos/crafterm',
      branch: 'CRF-1',
      base: 'develop',
      placement: 'tab',
      parentFolderId: 'p1',
      // The terminal carries the SAME name as the worktree (the branch).
      title: 'CRF-1',
      titleLocked: true,
      dailyTaskId: 't1'
    })
    expect(opts.claudePrompt).toContain('add a settings screen')
    // Claude runs in that same terminal — no separate pane.
    expect(openClaudeWithPrompt).not.toHaveBeenCalled()
  })

  it('moves the ticket to In Progress as soon as the terminal is up', async () => {
    const t = task()

    await openTaskInTerminal(t, () => {}, true)

    expect(t.status).toBe('wip')
    expect(upsert).toHaveBeenCalledWith(t)
  })

  it('leaves the ticket alone when the terminal never opened', async () => {
    createWorktreeInTerminal.mockResolvedValue({
      worktreePath: '/repos/worktrees/CRF-1',
      nodeId: null,
      paneId: null,
      existed: false
    })
    const t = task()

    await openTaskInTerminal(t, () => {}, true)

    expect(t.status).toBe('todo')
    expect(upsert).not.toHaveBeenCalled()
  })

  it('titles a local run by the task title, not a branch', async () => {
    const t = task()

    await openTaskInTerminal(t, () => {}, false)

    expect(openClaudeWithPrompt).toHaveBeenCalledWith(
      'p1',
      '/repos/crafterm',
      expect.stringContaining('add a settings screen'),
      'add a settings screen',
      't1',
      undefined,
      { model: undefined, effort: undefined }
    )
  })

  it('runs a local ticket without touching the worktree machinery', async () => {
    const t = task()

    await openTaskInTerminal(t, () => {}, false)

    expect(createWorktreeInTerminal).not.toHaveBeenCalled()
    expect(t.status).toBe('wip')
    expect(openClaudeWithPrompt).toHaveBeenCalled()
  })

  it('returns the id of the worktree tab it opened', async () => {
    createWorktreeInTerminal.mockImplementationOnce(async () => ({
      worktreePath: '/repos/worktrees/CRF-1',
      nodeId: 'w1',
      paneId: 'pane1',
      tabId: 'tab-9',
      existed: false
    }))

    await expect(openTaskInTerminal(task(), () => {}, true)).resolves.toBe('tab-9')
  })
})

describe('openTaskInTerminal — prompt preamble', () => {
  const PREAMBLE = 'Before you start: create a ticket for this work.'

  beforeEach(() => {
    vi.clearAllMocks()
    projects.length = 0
    projects.push({
      kind: 'project',
      id: 'p1',
      name: 'crafterm',
      path: '/repos/crafterm',
      issueKeyPrefix: 'CRF',
      children: []
    } as unknown as ProjectNode)
    createWorktreeInTerminal.mockResolvedValue({ tabId: 'tab-w' })
  })

  it('leaves the seeded prompt unchanged when no preamble is given', async () => {
    openClaudeWithPrompt.mockResolvedValueOnce('tab-1')

    await openTaskInTerminal(task(), () => {}, false)

    expect(openClaudeWithPrompt.mock.calls[0][2]).toBe('ultrathink CRF-1 add a settings screen')
  })

  it('puts the preamble in front of the local prompt and returns the new tab id', async () => {
    openClaudeWithPrompt.mockResolvedValueOnce('tab-3')
    const t = task()

    const tabId = await openTaskInTerminal(t, () => {}, false, { promptPreamble: PREAMBLE })

    expect(openClaudeWithPrompt.mock.calls[0][2]).toBe(`${PREAMBLE}\n\nultrathink CRF-1 add a settings screen`)
    expect(tabId).toBe('tab-3')
    // The ticket itself never carries the preamble.
    expect(t.title).toBe('add a settings screen')
    expect(t.description).toBeUndefined()
  })

  it('puts the preamble in front of the worktree prompt', async () => {
    createWorktreeInTerminal.mockResolvedValueOnce({
      worktreePath: '/repos/worktrees/CRF-1',
      nodeId: 'w1',
      paneId: 'pane1',
      tabId: 'tab-4',
      existed: false
    })

    const tabId = await openTaskInTerminal(task(), () => {}, true, { promptPreamble: PREAMBLE })

    expect(createWorktreeInTerminal.mock.calls[0][0].claudePrompt).toBe(
      `${PREAMBLE}\n\nultrathink CRF-1 add a settings screen`
    )
    expect(tabId).toBe('tab-4')
  })

  it.each([
    [false, ''],
    [true, 'ultrathink ']
  ])('leaves the key out of the body when asked, command first (ultrathink %s)', async (isUltrathink, prefix) => {
    const command = '/crafterm-ticket-create Create the ticket for this session.'
    const opts = { promptPreamble: command, shouldOmitKey: true, isUltrathink }
    const t = { ...task(), description: 'with a dark mode switch' }

    await openTaskInTerminal(t, () => {}, false, opts)
    await openTaskInTerminal(t, () => {}, true, opts)

    const prompt = `${command}\n\n${prefix}add a settings screen\n\nwith a dark mode switch`
    expect(openClaudeWithPrompt.mock.calls[0][2]).toBe(prompt)
    expect(createWorktreeInTerminal.mock.calls[0][0].claudePrompt).toBe(prompt)
    // Only the prompt changes: the worktree is still named after the key.
    expect(createWorktreeInTerminal.mock.calls[0][0].branch).toBe('CRF-1')
  })

  it('returns null and opens nothing when the task has no project', async () => {
    const t = { ...task(), projectId: undefined } as DailyPlanTask

    await expect(openTaskInTerminal(t, () => {}, false)).resolves.toBeNull()
    expect(openClaudeWithPrompt).not.toHaveBeenCalled()
  })
})

describe('openTaskInTerminal — ultrathink and launch options', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projects.length = 0
    projects.push({
      kind: 'project',
      id: 'p1',
      name: 'crafterm',
      path: '/repos/crafterm',
      issueKeyPrefix: 'CRF',
      children: []
    } as unknown as ProjectNode)
    createWorktreeInTerminal.mockResolvedValue({
      worktreePath: '/repos/worktrees/CRF-1',
      nodeId: 'w1',
      paneId: 'pane1',
      tabId: 'tab-w',
      existed: false
    })
    openClaudeWithPrompt.mockResolvedValue('tab-l')
  })

  it('prefixes the prompt with ultrathink by default in a local run', async () => {
    await openTaskInTerminal(task(), () => {}, false)

    expect(openClaudeWithPrompt.mock.calls[0][2]).toBe('ultrathink CRF-1 add a settings screen')
  })

  it('prefixes the prompt with ultrathink by default in a worktree run', async () => {
    await openTaskInTerminal(task(), () => {}, true)

    expect(createWorktreeInTerminal.mock.calls[0][0].claudePrompt).toBe('ultrathink CRF-1 add a settings screen')
  })

  it('drops the ultrathink prefix when isUltrathink is false in a local run', async () => {
    await openTaskInTerminal(task(), () => {}, false, { isUltrathink: false })

    expect(openClaudeWithPrompt.mock.calls[0][2]).toBe('CRF-1 add a settings screen')
  })

  it('drops the ultrathink prefix when isUltrathink is false in a worktree run', async () => {
    await openTaskInTerminal(task(), () => {}, true, { isUltrathink: false })

    expect(createWorktreeInTerminal.mock.calls[0][0].claudePrompt).toBe('CRF-1 add a settings screen')
  })

  it('passes the model and effort to the local launch', async () => {
    await openTaskInTerminal(task(), () => {}, false, { model: 'opus', effort: 'max' })

    expect(openClaudeWithPrompt.mock.calls[0][6]).toEqual({ model: 'opus', effort: 'max' })
  })

  it('hands the tab launch options to the local and the worktree launch', async () => {
    const launch = { paneStableId: 'stable-1', isBackground: () => true, onOpened: vi.fn() }

    await openTaskInTerminal(task(), () => {}, false, launch)
    await openTaskInTerminal(task(), () => {}, true, launch)

    expect(openClaudeWithPrompt.mock.calls[0][6]).toMatchObject(launch)
    expect(createWorktreeInTerminal.mock.calls[0][0]).toMatchObject(launch)
  })

  it('passes the model and effort to the worktree launch', async () => {
    await openTaskInTerminal(task(), () => {}, true, { model: 'haiku', effort: 'low' })

    expect(createWorktreeInTerminal.mock.calls[0][0]).toMatchObject({ model: 'haiku', effort: 'low' })
  })
})
