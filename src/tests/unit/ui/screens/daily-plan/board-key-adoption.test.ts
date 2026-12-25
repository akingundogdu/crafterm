// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { DailyPlanTask, Pane, ProjectNode, TabNode, WorktreeNode } from '@views/types/types'
import type { PmTicketLink } from '@services/pm-ticket/pm-ticket.types'

const refreshPaneDailyTask = vi.fn()
const triggerActiveDailyRerender = vi.fn()
const requestSidebar = vi.fn()
const save = vi.fn()
const upsert = vi.fn()
const tasks: DailyPlanTask[] = []
const panes = new Map<string, Pane>()
const state: { tree: ProjectNode[] } = { tree: [] }

vi.mock('@views/state/state', () => ({ state, panes, requestSidebar: () => requestSidebar() }))
vi.mock('@repositories/persistence.service', () => ({ persistence: { save: () => save() } }))
vi.mock('@repositories', () => ({ dailyTaskRepo: { upsert: (t: DailyPlanTask) => upsert(t) } }))
vi.mock('@views/catalog/catalog', () => ({
  findProjectById: (tree: ProjectNode[], id: string) => tree.find((p) => p.id === id) ?? null
}))
vi.mock('@services/worktrees', () => ({
  worktreeNodeForBranch: (p: ProjectNode, branch: string) =>
    p.children.find((n) => n.kind === 'worktree' && n.branch === branch) ?? null
}))
vi.mock('@views/pane/pane', () => ({ refreshPaneDailyTask: (id: string) => refreshPaneDailyTask(id) }))
vi.mock('@views/screens/daily-plan/daily-plan.entry', () => ({
  triggerActiveDailyRerender: () => triggerActiveDailyRerender()
}))
vi.mock('@views/screens/daily-plan/daily-plan.store', () => ({
  taskById: (id: string) => tasks.find((t) => t.id === id),
  worktreeBranchForTask: (t: DailyPlanTask, key: string) => (t.worktreeSlug ? `${key}-${t.worktreeSlug}` : key)
}))

const { singlePage } = await import('@views/tree/tree')
const { awaitBoardKey, stopAwaitingBoardKey, adoptBoardKey } = await import(
  '@views/screens/daily-plan/board-key-adoption'
)

const LINK: PmTicketLink = {
  key: 'ABC-42',
  taskId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  release: null
}
const PANE = 'stable-1'

function addTask(id: string, issueKey: string): DailyPlanTask {
  const task: DailyPlanTask = {
    id,
    title: 'fix the header',
    issueKey,
    worktreeSlug: 'fix-header',
    projectId: 'p1',
    status: 'wip',
    priority: 'medium',
    date: '2026-07-13',
    order: 0,
    tagIds: [],
    createdAt: 1,
    updatedAt: 1
  }
  tasks.push(task)
  return task
}

function addTerminal(title: string): { tab: TabNode; pane: Pane; worktree: WorktreeNode } {
  const htitle = document.createElement('span')
  htitle.textContent = title
  const pane = { id: 'pane-1', stableId: PANE, title, titleLocked: true, htitle } as Pane
  panes.set(pane.id, pane)
  const tab: TabNode = {
    kind: 'tab',
    id: 't1',
    title,
    titleLocked: true,
    color: null,
    pinned: false,
    ...singlePage({ type: 'leaf', paneId: pane.id })
  }
  const worktree: WorktreeNode = {
    kind: 'worktree',
    id: 'w1',
    name: 'CRF-6-fix-header',
    color: null,
    collapsed: false,
    pinned: false,
    children: [tab],
    branch: 'CRF-6-fix-header',
    worktreePath: '/repos/worktrees/CRF-6-fix-header'
  }
  state.tree = [{ kind: 'project', id: 'p1', name: 'crafterm', children: [worktree] } as unknown as ProjectNode]
  return { tab, pane, worktree }
}

describe('adopting the board key', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tasks.length = 0
    panes.clear()
    state.tree = []
    stopAwaitingBoardKey(PANE)
  })

  it('gives the key to the task of a registered pane and refreshes what shows it', () => {
    const task = addTask('task-1', 'CRF-6')
    addTerminal('CRF-6-fix-header')
    // The chip reads the key from the repository, so the task must be stored first.
    refreshPaneDailyTask.mockImplementationOnce(() => expect(upsert).toHaveBeenCalledWith(task))
    awaitBoardKey(PANE, 'task-1')

    adoptBoardKey(PANE, LINK)

    expect(task).toMatchObject({ issueKey: 'ABC-42', isBoardKey: true, localKey: 'CRF-6' })
    expect(task.updatedAt).toBeGreaterThan(1)
    expect(refreshPaneDailyTask).toHaveBeenCalledWith('pane-1')
    expect(triggerActiveDailyRerender).toHaveBeenCalledTimes(1)
    expect(requestSidebar).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('renames the titles that are still the old branch, and the worktree the task is matched to', () => {
    addTask('task-1', 'CRF-6')
    const { tab, pane, worktree } = addTerminal('CRF-6-fix-header')
    awaitBoardKey(PANE, 'task-1')

    adoptBoardKey(PANE, LINK)

    expect(tab.title).toBe('ABC-42-fix-header')
    expect(pane.title).toBe('ABC-42-fix-header')
    expect(pane.htitle.textContent).toBe('ABC-42-fix-header')
    expect(tab.titleLocked).toBe(true)
    expect(worktree.branch).toBe('ABC-42-fix-header')
    expect(worktree.worktreePath).toBe('/repos/worktrees/CRF-6-fix-header')
  })

  it.each(['my own name', 'fix the header'])('keeps the title "%s"', (title) => {
    const task = addTask('task-1', 'CRF-6')
    const { tab, pane } = addTerminal(title)
    awaitBoardKey(PANE, 'task-1')

    adoptBoardKey(PANE, LINK)

    expect(task.issueKey).toBe('ABC-42')
    expect(tab.title).toBe(title)
    expect(pane.title).toBe(title)
    expect(pane.htitle.textContent).toBe(title)
  })

  it('changes nothing for a pane that is not registered', () => {
    const task = addTask('task-1', 'CRF-6')
    const { tab, worktree } = addTerminal('CRF-6-fix-header')

    adoptBoardKey(PANE, LINK)

    expect(task).toMatchObject({ issueKey: 'CRF-6', updatedAt: 1 })
    expect(tab.title).toBe('CRF-6-fix-header')
    expect(worktree.branch).toBe('CRF-6-fix-header')
    expect(upsert).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('ignores a null link and still takes the first real one', () => {
    const task = addTask('task-1', 'CRF-6')
    awaitBoardKey(PANE, 'task-1')

    adoptBoardKey(PANE, null)
    expect(task.issueKey).toBe('CRF-6')

    adoptBoardKey(PANE, LINK)
    expect(task.issueKey).toBe('ABC-42')
  })

  it('ignores a second link', () => {
    const task = addTask('task-1', 'CRF-6')
    awaitBoardKey(PANE, 'task-1')

    adoptBoardKey(PANE, LINK)
    adoptBoardKey(PANE, { ...LINK, key: 'ABC-43' })

    expect(task.issueKey).toBe('ABC-42')
    expect(upsert).toHaveBeenCalledTimes(1)
  })

  it('takes a key another task already has', () => {
    addTask('task-0', 'ABC-42')
    const task = addTask('task-1', 'CRF-6')
    awaitBoardKey(PANE, 'task-1')
    adoptBoardKey(PANE, LINK)
    expect(task.issueKey).toBe('ABC-42')
  })

  it('does nothing once the registration was dropped or the task is gone', () => {
    const task = addTask('task-1', 'CRF-6')
    awaitBoardKey(PANE, 'task-1')
    stopAwaitingBoardKey(PANE)
    adoptBoardKey(PANE, LINK)
    expect(task.issueKey).toBe('CRF-6')

    awaitBoardKey(PANE, 'gone')
    adoptBoardKey(PANE, LINK)
    expect(upsert).not.toHaveBeenCalled()
  })
})
