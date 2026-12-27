import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { FolderNode, ProjectNode, SidebarNode, TabNode, WorktreeNode } from '@views/types/types'
import { makeFolder, makeProject } from '@views/tree/tree'

const h = vi.hoisted(() => ({
  state: { tree: [] as unknown[], selectedNodeId: 'mine', activeTabId: 'mine' },
  listWorktrees: vi.fn(),
  seq: 0
}))

vi.mock('@services', () => ({ gitService: { listWorktrees: h.listWorktrees }, soundService: {}, terminalService: {}, appService: {} }))
vi.mock('@views/state/state', () => ({
  state: h.state,
  settings: {},
  requestSidebar: () => {},
  uid: (p: string) => `${p}-${++h.seq}`,
  pushNotification: () => {},
  paneActions: { reactivateTab: () => {} }
}))
vi.mock('@repositories/persistence.service', () => ({ persistence: { save: () => {} } }))
vi.mock('@views/commands/commands', () => ({ archiveTab: (t: TabNode) => void (t.status = 'archived') }))
vi.mock('@views/components/worktree-progress/worktree-progress', () => ({ showWorktreeProgress: () => ({}) }))
vi.mock('@views/components/worktree-progress/worktree-progress.store', () => ({ REMOVE_STEPS: [] }))
vi.mock('@services/bgproc', () => ({ runHiddenAndWait: vi.fn(), removeProcess: () => {} }))
vi.mock('@views/components/dialog/prompt-form', () => ({ promptForm: async () => null }))
vi.mock('@views/components/dialog/confirm', () => ({ promptConfirm: async () => true }))

const { moveToSlackFolder, reconcileWorktrees, returnSlackWorktrees, worktreeNodeForBranch, worktreeProjectOf } = await import(
  '@services/worktrees'
)

const ROOT = '/repos/alpha'
const tree = h.state.tree as SidebarNode[]
let project: ProjectNode

const git = (...branches: string[]): void =>
  h.listWorktrees.mockResolvedValue({
    root: ROOT,
    worktrees: [{ path: ROOT, branch: 'main' }, ...branches.map((b) => ({ path: `/repos/worktrees/${b}`, branch: b }))]
  })
const node = (branch: string): WorktreeNode => {
  const found = worktreeNodeForBranch(project, branch)
  if (!found) throw new Error(`no node for ${branch}`)
  return found
}
const folders = (): FolderNode[] => project.children.filter((n): n is FolderNode => n.kind === 'folder')
const slack = (): FolderNode | undefined => folders().find((f) => f.slackProjectId === project.id)
const branchesIn = (folder?: FolderNode): string[] => (folder?.children ?? []).flatMap((n) => (n.kind === 'worktree' ? [n.branch] : []))
const container = (): FolderNode | undefined => folders().find((f) => f.worktreeContainer)

beforeEach(async () => {
  project = { ...makeProject('p1', 'alpha', ROOT), supportWorktree: true }
  tree.splice(0, tree.length, project)
  git('mine', 'job-1')
  await reconcileWorktrees()
  moveToSlackFolder(project, node('job-1'))
})

describe('the Slack folder of a project', () => {
  it('is made for the first job, and later ones go into the same one', async () => {
    expect(slack()?.name).toBe('Slack')
    git('mine', 'job-1', 'job-2')
    await reconcileWorktrees()
    moveToSlackFolder(project, node('job-2'))
    expect(folders()).toHaveLength(2)
    expect(branchesIn(slack())).toEqual(['job-1', 'job-2'])
    expect(branchesIn(container())).toEqual(['mine'])
    expect(h.state).toMatchObject({ selectedNodeId: 'mine', activeTabId: 'mine' })
  })

  it('keeps its worktrees through the sync, without a second node for them', async () => {
    await reconcileWorktrees()
    await reconcileWorktrees()
    expect(branchesIn(slack())).toEqual(['job-1'])
    expect(branchesIn(container())).toEqual(['mine'])
  })

  it('archives a removed worktree with its terminals, and brings it back, as anywhere else', async () => {
    const tab = { kind: 'tab', id: 't1', pages: [] } as unknown as TabNode
    node('job-1').children.push(tab)
    git('mine')
    await reconcileWorktrees()
    expect(node('job-1').status).toBe('archived')
    expect(tab).toMatchObject({ status: 'archived', archivedByWorktree: true })
    git('mine', 'job-1')
    await reconcileWorktrees()
    expect(node('job-1').status).toBe('idle')
    expect(branchesIn(container())).toEqual(['mine'])
  })

  it('is found again by its mark once it was renamed and moved, also out of the project', async () => {
    const folder = slack()
    if (!folder) throw new Error('no folder')
    folder.name = 'Bot'
    project.children = project.children.filter((n) => n !== folder)
    const outer = makeFolder('outer', 'Work')
    outer.children.push(folder)
    tree.push(outer)
    git('mine', 'job-1', 'job-2')
    await reconcileWorktrees()
    expect(branchesIn(container())).toEqual(['mine', 'job-2'])
    moveToSlackFolder(project, node('job-2'))
    expect(branchesIn(folder)).toEqual(['job-1', 'job-2'])
    // Removing a worktree needs the repository it belongs to.
    expect(worktreeProjectOf(folder.children[0])).toBe(project)
  })

  it('takes no ordinary folder that the user called Slack', () => {
    const own = makeFolder('own', 'Slack')
    project.children = [own, ...project.children.filter((n) => n !== slack())]
    git('mine', 'job-3')
    return reconcileWorktrees().then(() => {
      moveToSlackFolder(project, node('job-3'))
      expect(own.children).toEqual([])
      expect(branchesIn(slack())).toEqual(['job-3'])
    })
  })

  it('gives its worktrees back when it is deleted, and the next job makes a new one', async () => {
    const folder = slack()
    if (!folder) throw new Error('no folder')
    const inner = makeFolder('inner', 'Old')
    inner.children = folder.children.splice(0)
    folder.children.push(inner)
    returnSlackWorktrees(folder)
    project.children = project.children.filter((n) => n !== folder)
    await reconcileWorktrees()
    expect(branchesIn(container())).toEqual(['mine', 'job-1'])
    moveToSlackFolder(project, node('job-1'))
    expect(slack()).not.toBe(folder)
    expect(branchesIn(slack())).toEqual(['job-1'])
  })

  it.each([
    ['outside of the project', () => tree],
    ['within the project', () => project.children]
  ])('leaves a worktree where it is when the folder is as deep as folders may be, %s', async (_name, start) => {
    const folder = slack()
    if (!folder) throw new Error('no folder')
    project.children = project.children.filter((n) => n !== folder)
    let children = start()
    for (let i = 0; i < 3; i++) {
      const level = makeFolder(`l${i}`, 'x')
      children.push(level)
      children = level.children
    }
    children.push(folder)
    git('mine', 'job-1', 'job-2')
    await reconcileWorktrees()
    moveToSlackFolder(project, node('job-2'))
    expect(branchesIn(container())).toEqual(['mine', 'job-2'])
  })
})

describe('Slack folders and worktrees of two projects', () => {
  const PATHS: Record<string, string[]> = {}
  let other: ProjectNode
  let b1: WorktreeNode
  let bTab: TabNode
  const slackOf = (p: ProjectNode): FolderNode => {
    const found = p.children.find((n): n is FolderNode => n.kind === 'folder' && n.slackProjectId === p.id)
    if (!found) throw new Error('no folder')
    return found
  }
  const containerOf = (p: ProjectNode): FolderNode | undefined =>
    p.children.find((n): n is FolderNode => n.kind === 'folder' && !!n.worktreeContainer)

  beforeEach(async () => {
    other = { ...makeProject('p2', 'beta', '/repos/beta'), supportWorktree: true }
    tree.push(other)
    PATHS[ROOT] = ['mine', 'job-1']
    PATHS['/repos/beta'] = ['b1', 'b2']
    h.listWorktrees.mockImplementation(async (root: string) => ({
      root,
      worktrees: [root, ...PATHS[root].map((b) => `/repos/worktrees/${b}`)].map((path) => ({ path, branch: path.split('/').at(-1) }))
    }))
    await reconcileWorktrees()
    const found = worktreeNodeForBranch(other, 'b1')
    if (!found) throw new Error('no b1')
    b1 = found
    bTab = { kind: 'tab', id: 'tb', pages: [] } as unknown as TabNode
    b1.children.push(bTab)
    moveToSlackFolder(other, b1)
  })

  const expectUntouched = async (): Promise<void> => {
    await reconcileWorktrees()
    await reconcileWorktrees()
    expect(b1.status).toBe('idle')
    expect(bTab.status).toBeUndefined()
    expect(worktreeProjectOf(b1)).toBe(other)
    expect(branchesIn(containerOf(other))).toEqual(['b2'])
    expect(branchesIn(container())).toEqual(['mine'])
    expect(worktreeNodeForBranch(project, 'b1')).toBeNull()
  }

  it('leaves the folder of one project alone within the folder of the other', async () => {
    const inner = slackOf(other)
    other.children = other.children.filter((n) => n !== inner)
    slackOf(project).children.push(inner)
    await expectUntouched()
    expect(slackOf(project).children).toContain(inner)
    PATHS['/repos/beta'] = ['b2']
    await reconcileWorktrees()
    expect(b1.status).toBe('archived') // by its own project
  })

  it('leaves a single worktree of one project alone in the folder of the other', async () => {
    slackOf(other).children = []
    slackOf(project).children.push(b1)
    await expectUntouched()
    expect(slackOf(project).children).toContain(b1)
  })

  it('leaves a worktree without a mark alone when git does not list it, and guesses no repository for it', async () => {
    const b2 = worktreeNodeForBranch(other, 'b2')
    const from = containerOf(other)
    if (!b2 || !from) throw new Error('no b2')
    from.children = []
    slackOf(project).children.push(b2)
    expect(worktreeProjectOf(b2)).toBeNull()
    await reconcileWorktrees()
    expect(b2.status).toBe('idle')
    expect(b2.slackProjectId).toBeUndefined()
  })

  it('takes over a worktree of its own that the user put there, without a second node', async () => {
    const mine = node('mine')
    const from = container()
    if (!from) throw new Error('no container')
    from.children = []
    slackOf(project).children.push(mine)
    await reconcileWorktrees()
    expect(branchesIn(container())).toEqual([])
    expect(worktreeProjectOf(mine)).toBe(project)
    PATHS[ROOT] = ['job-1']
    await reconcileWorktrees()
    expect(mine.status).toBe('archived')
  })

  it('gives back only its own worktrees when it is deleted', () => {
    const folder = slackOf(project)
    slackOf(other).children = []
    folder.children.push(b1)
    returnSlackWorktrees(folder)
    expect(folder.children).toEqual([b1])
    expect(branchesIn(container())).toEqual(['mine', 'job-1'])
  })
})
