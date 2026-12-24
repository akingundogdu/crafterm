// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { DailyPlanTag, DailyPlanTask, ProjectNode } from '@views/types/types'
import type { PmTicketAttempt } from '@models/pm-ticket-attempt'
import type { TabLaunch } from '@views/commands/commands.types'

const upsert = vi.fn()
const openTaskInTerminal = vi.fn()
const promptConfirm = vi.fn()
const branchesAt = vi.fn()
const newTab = vi.fn()
const showSpotlight = vi.fn()
const writePastedImage = vi.fn()
const setTabWorkStatus = vi.fn()
const createTicket = vi.fn()
const writeLink = vi.fn()
const listWorktrees = vi.fn()
const notify = vi.fn()
const pushNotification = vi.fn()
let uidSeq = 0

const projects: ProjectNode[] = []
const tags: DailyPlanTag[] = []
const tasks: DailyPlanTask[] = []
const attempts: PmTicketAttempt[] = []

vi.mock('@views/state/spine', () => ({
  pushNotification: (...args: unknown[]) => pushNotification(...args),
  state: { tree: [] },
  settings: {
    workStatuses: [
      { id: 'now', title: 'Working on now', color: '#3b82f6' },
      { id: 'review', title: 'Review', color: '#f2643a' }
    ]
  }
}))
vi.mock('@views/lib/uid', () => ({ uid: (prefix: string) => `${prefix}-${++uidSeq}` }))
vi.mock('@repositories', async () => {
  const { createArrayRepository } = await import('@repositories/repository')
  const taskRepo = createArrayRepository<DailyPlanTask>(() => tasks, () => {})
  return {
    dailyTaskRepo: {
      getAll: () => tasks,
      upsert: (t: DailyPlanTask) => {
        taskRepo.upsert(t)
        upsert(t)
      }
    },
    dailyTagRepo: { getAll: () => tags },
    pmTicketAttemptRepo: createArrayRepository<PmTicketAttempt>(() => attempts, () => {})
  }
})
vi.mock('@views/catalog/catalog', () => ({
  projectTree: () => projects.map((p) => ({ p, depth: 0 })),
  findProjectById: (_tree: unknown, id: string) => projects.find((p) => p.id === id) ?? null
}))
vi.mock('@views/screens/daily-plan/daily-plan.store', () => ({
  todayKey: () => '2026-07-13',
  nextOrder: () => 0,
  sanitizeSlug: (raw: string) =>
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, ''),
  worktreeBranchForTask: (t: DailyPlanTask, key: string) => (t.worktreeSlug ? `${key}-${t.worktreeSlug}` : key)
}))
vi.mock('@views/screens/daily-plan/daily-plan.entry', () => ({
  openTaskInTerminal: (...args: unknown[]) => openTaskInTerminal(...args)
}))
vi.mock('@views/components/dialog/confirm', () => ({
  promptConfirm: (...args: unknown[]) => promptConfirm(...args)
}))
vi.mock('@services', () => ({
  appService: { notify: (...args: unknown[]) => notify(...args) },
  gitService: {
    branchesAt: (cwd: string) => branchesAt(cwd),
    listWorktrees: (cwd: string) => listWorktrees(cwd)
  },
  fsService: { writePastedImage: (...args: unknown[]) => writePastedImage(...args) },
  pmTicketService: {
    create: (...args: unknown[]) => createTicket(...args),
    writeLink: (...args: unknown[]) => writeLink(...args)
  }
}))
vi.mock('@views/commands/commands', () => ({
  newTab: () => newTab(),
  setTabWorkStatus: (...args: unknown[]) => setTabWorkStatus(...args)
}))
vi.mock('@views/screens/spotlight/spotlight', () => ({ showSpotlight: (tab: string) => showSpotlight(tab) }))

const { default: attachmentsStore } = await import(
  '@views/screens/content/components/composer-attachments.store'
)
const {
  default: store,
  setDraft,
  getDraft,
  seedDraftInto,
  slashQueryAt,
  slashItemsFor,
  textWithoutSlash,
  openNewTerminal,
  openSpotlight,
  getTitleDraft,
  getBranchDraft,
  syncTitleFromPrompt,
  setTitleDraft,
  setBranchDraft,
  resetTicketMeta,
  seedMetaInto,
  liveSlug,
  buildPmPreamble,
  getPmTicketKeyDraft
} = await import('@views/screens/content/components/agent-composer.store')
const { settings } = await import('@views/state/spine')

function project(id: string, name: string, prefix?: string): ProjectNode {
  return {
    kind: 'project',
    id,
    name,
    path: `/repos/${name}`,
    issueKeyPrefix: prefix,
    children: []
  } as unknown as ProjectNode
}

function tag(id: string, name: string): DailyPlanTag {
  return { id, name, color: '#4a9eff' }
}

describe('AgentComposerStore', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    projects.length = 0
    tags.length = 0
    store.clearLabels()
    attachmentsStore.clear()
    promptConfirm.mockResolvedValue(true)
    branchesAt.mockResolvedValue([])
    setDraft('')
    resetTicketMeta()
    store.projectId = null
    store.branches = []
    store.mode = 'local'
    store.isPlanMode = false
  })

  it('selects the first project and prefers main as the base branch', async () => {
    projects.push(project('p1', 'alpha', 'ALP'), project('p2', 'beta', 'BET'))
    branchesAt.mockResolvedValue(['feature-x', 'main', 'develop'])

    await store.refresh()

    expect(store.projectId).toBe('p1')
    expect(branchesAt).toHaveBeenCalledWith('/repos/alpha')
    expect(store.baseBranch).toBe('main')
  })

  it('falls back to the newest branch when there is no main', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    branchesAt.mockResolvedValue(['develop', 'legacy'])

    await store.refresh()

    expect(store.baseBranch).toBe('develop')
  })

  it('reloads the branches when the project changes', async () => {
    projects.push(project('p1', 'alpha', 'ALP'), project('p2', 'beta', 'BET'))
    branchesAt.mockResolvedValue(['main'])
    await store.refresh()

    await store.setProject('p2')

    expect(store.projectId).toBe('p2')
    expect(branchesAt).toHaveBeenLastCalledWith('/repos/beta')
  })

  it('files a ticket and runs it in a worktree off the selected base', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    branchesAt.mockResolvedValue(['main', 'develop'])
    await store.refresh()
    store.setBaseBranch('develop')
    store.setMode('worktree')
    store.setPlanMode(true)

    await store.submit('  add a settings screen  ')

    const task = upsert.mock.calls[0][0] as DailyPlanTask
    expect(task).toMatchObject({
      title: 'add a settings scree',
      description: 'add a settings screen',
      projectId: 'p1',
      status: 'todo'
    })
    expect(openTaskInTerminal).toHaveBeenCalledWith(task, expect.any(Function), true, {
      base: 'develop',
      isPlanMode: true,
      model: null,
      effort: null,
      isUltrathink: false
    })
  })

  it('runs a local ticket in the project itself', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()

    await store.submit('fix the header')

    expect(openTaskInTerminal).toHaveBeenCalledWith(expect.anything(), expect.any(Function), false, {
      base: store.baseBranch,
      isPlanMode: false,
      model: null,
      effort: null,
      isUltrathink: false
    })
  })

  it('clears the draft once the ticket is filed', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    setDraft('fix the header')

    await store.submit('fix the header')

    expect(getDraft()).toBe('')
  })

  it('ends with an empty draft even when the Cmd+Enter keyup writes the stale text back mid-launch', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    setDraft('fix the header')
    let launch!: () => void
    openTaskInTerminal.mockReturnValueOnce(new Promise<void>((resolve) => (launch = resolve)))

    const pending = store.submit('fix the header')
    // The Cmd+Enter keyup fires on the textarea while the launch is in flight; its
    // selection handler writes the textarea's still-stale value back into the draft.
    setDraft('fix the header')
    launch()
    await pending

    expect(getDraft()).toBe('')
  })

  it('reports whether the ticket was filed', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()

    await expect(store.submit('fix the header')).resolves.toBe(true)
    await expect(store.submit('   ')).resolves.toBe(false)
  })

  it('keeps the draft when the terminal launch fails, so the prompt survives for a retry', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    setDraft('fix the header')
    openTaskInTerminal.mockRejectedValueOnce(new Error('spawn failed'))

    await expect(store.submit('fix the header')).rejects.toThrow('spawn failed')

    expect(getDraft()).toBe('fix the header')
    expect(store.isBusy).toBe(false)
  })

  it('shortens a long prompt to a 20-char title and keeps the full text as the description', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    const long = 'fix the header button color and hover state'

    await store.submit(long)

    const task = upsert.mock.calls[0][0] as DailyPlanTask
    expect(task.title).toBe(long.slice(0, 20))
    expect(task.title.length).toBe(20)
    expect(task.description).toBe(long)
  })

  it('keeps a short prompt as the whole title with no description', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()

    await store.submit('short one')

    const task = upsert.mock.calls[0][0] as DailyPlanTask
    expect(task.title).toBe('short one')
    expect(task.description).toBeUndefined()
  })

  it('hands the pasted image paths to Claude through the description, not the title', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    writePastedImage.mockImplementation((_d: string, ext: string, name: string) => `/tmp/batch/${name}.${ext}`)
    await attachmentsStore.add([
      {
        name: 'clip',
        type: 'image/png',
        arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2]).buffer)
      } as unknown as File
    ])

    await store.submit('fix the header')

    const task = upsert.mock.calls[0][0] as DailyPlanTask
    expect(task.title).toBe('fix the header')
    expect(task.description).toBe('fix the header\n\nAttached image:\nimage-1: /tmp/batch/image-1.png')
    // Filed — the next ticket starts with no attachments.
    expect(attachmentsStore.items).toEqual([])
  })

  it('re-seeds the textarea from the draft on show, so it clears after a submit', () => {
    const input = document.createElement('textarea')
    document.body.appendChild(input)

    setDraft('hello world', 5)
    seedDraftInto(input)
    expect(input.value).toBe('hello world')
    expect(input.selectionStart).toBe(5)

    setDraft('')
    seedDraftInto(input)
    expect(input.value).toBe('')

    input.remove()
  })

  it('ignores an empty prompt', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()

    await store.submit('   ')

    expect(upsert).not.toHaveBeenCalled()
    expect(openTaskInTerminal).not.toHaveBeenCalled()
  })

  it('refuses to file a ticket for a project with no issue key prefix', async () => {
    projects.push(project('p1', 'alpha'))
    await store.refresh()

    await store.submit('fix the header')

    expect(upsert).not.toHaveBeenCalled()
    expect(promptConfirm).toHaveBeenCalledTimes(1)
  })

  it('warns when there is no project at all', async () => {
    await store.refresh()

    await store.submit('fix the header')

    expect(upsert).not.toHaveBeenCalled()
    expect(promptConfirm).toHaveBeenCalledTimes(1)
  })
})

describe('the title and branch drafts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projects.length = 0
    tags.length = 0
    store.clearLabels()
    promptConfirm.mockResolvedValue(true)
    branchesAt.mockResolvedValue([])
    setDraft('')
    resetTicketMeta()
    store.projectId = null
    store.mode = 'local'
    store.isPlanMode = false
  })

  it('mirrors the prompt head into the title and its slug into the branch', () => {
    syncTitleFromPrompt('Fix the header button color')

    expect(getTitleDraft()).toBe('Fix the header butto')
    expect(getTitleDraft().length).toBe(20)
    expect(getBranchDraft()).toBe('fix-the-header-butto')
  })

  it('a hand-edited title breaks the prompt bond and re-derives the branch', () => {
    syncTitleFromPrompt('fix the header')
    setTitleDraft('Login fix')
    expect(getBranchDraft()).toBe('login-fix')

    syncTitleFromPrompt('something else entirely')

    expect(getTitleDraft()).toBe('Login fix')
    expect(getBranchDraft()).toBe('login-fix')
  })

  it('slugs a hand-typed branch but re-derives it on the next title change', () => {
    expect(setBranchDraft('My Branch')).toBe('my-branch')
    expect(getBranchDraft()).toBe('my-branch')

    setTitleDraft('new title')

    expect(getBranchDraft()).toBe('new-title')
  })

  it('keeps a trailing dash while the branch is being typed', () => {
    expect(liveSlug('fix-')).toBe('fix-')
    expect(liveSlug('  Fix Login ')).toBe('fix-login-')
  })

  it('files the ticket with the custom title and the sanitized branch slug', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    setTitleDraft('Login fix')
    setBranchDraft('login-flow-')

    await store.submit('rework the whole login flow')

    const task = upsert.mock.calls[0][0] as DailyPlanTask
    expect(task.title).toBe('Login fix')
    expect(task.description).toBe('rework the whole login flow')
    expect(task.worktreeSlug).toBe('login-flow')
  })

  it('falls back to the prompt head when the title was emptied', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    setTitleDraft('')

    await store.submit('fix the header')

    const task = upsert.mock.calls[0][0] as DailyPlanTask
    expect(task.title).toBe('fix the header')
    expect(task.worktreeSlug).toBeUndefined()
  })

  it('resets the drafts once the ticket is filed, restoring the prompt bond', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    setTitleDraft('Login fix')

    await store.submit('rework the login flow')

    expect(getTitleDraft()).toBe('')
    expect(getBranchDraft()).toBe('')
    syncTitleFromPrompt('next piece of work')
    expect(getTitleDraft()).toBe('next piece of work')
  })

  it('seeds the meta inputs from the drafts', () => {
    const title = document.createElement('input')
    const branch = document.createElement('input')
    setTitleDraft('Login fix')

    seedMetaInto(title, branch)

    expect(title.value).toBe('Login fix')
    expect(branch.value).toBe('login-fix')
  })
})

describe('the escape hatches under the composer', () => {
  beforeEach(() => vi.clearAllMocks())

  it('starts a new terminal', () => {
    openNewTerminal()
    expect(newTab).toHaveBeenCalledTimes(1)
  })

  it('opens the spotlight on its Projects tab', () => {
    openSpotlight()
    expect(showSpotlight).toHaveBeenCalledWith('projects')
  })
})

describe('the "/" menu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projects.length = 0
    tags.length = 0
    store.clearLabels()
    store.closeSlash()
    store.projectId = null
    store.mode = 'local'
    store.isPlanMode = false
    setDraft('')
  })

  it('reads the token being typed at the caret', () => {
    expect(slashQueryAt('/bac', 4)).toEqual({ query: 'bac', start: 0 })
    expect(slashQueryAt('fix the header /pl', 18)).toEqual({ query: 'pl', start: 15 })
    expect(slashQueryAt('/plan and more', 5)).toEqual({ query: 'plan', start: 0 })
  })

  it('is not a token mid-word, after a space, or once the caret left it', () => {
    expect(slashQueryAt('http://x', 8)).toBeNull()
    expect(slashQueryAt('/plan done', 10)).toBeNull()
    expect(slashQueryAt('nothing here', 12)).toBeNull()
  })

  it('lists commands and projects, exact match first', () => {
    projects.push(project('p1', 'backend', 'BE'), project('p2', 'backoffice', 'BO'))

    expect(slashItemsFor('back').map((i) => i.label)).toEqual(['backend', 'backoffice'])
    expect(slashItemsFor('backend')[0]).toMatchObject({ kind: 'project', projectId: 'p1' })
    expect(slashItemsFor('pl').map((i) => i.label)).toEqual(['plan'])
  })

  it('ranks a prefix hit above a mid-word one', () => {
    projects.push(project('p1', 'my-backend'), project('p2', 'backend-api'))

    expect(slashItemsFor('backend').map((i) => i.label)).toEqual(['backend-api', 'my-backend'])
  })

  it('opens and closes as the caret moves in and out of a token', () => {
    projects.push(project('p1', 'backend', 'BE'))

    store.syncSlash('/back', 5)
    expect(store.isSlashOpen).toBe(true)
    expect(store.activeSlashItem?.label).toBe('backend')

    store.syncSlash('/back done', 10)
    expect(store.isSlashOpen).toBe(false)
  })

  it('wraps around while moving through the entries', () => {
    store.syncSlash('/', 1)
    const count = store.slashItems.length
    expect(count).toBeGreaterThan(1)

    store.moveSlash(-1)
    expect(store.slashIndex).toBe(count - 1)
    store.moveSlash(1)
    expect(store.slashIndex).toBe(0)
  })

  it('picking a project selects it and cuts the token out of the prompt', () => {
    projects.push(project('p1', 'backend', 'BE'))
    branchesAt.mockResolvedValue(['main'])
    const text = 'fix the header /backend'
    store.syncSlash(text, text.length)

    const item = store.activeSlashItem!
    const next = store.applySlash(item, text, text.length)

    expect(store.projectId).toBe('p1')
    // The space that preceded the token stays — the caret lands right after it.
    expect(next).toEqual({ text: 'fix the header ', caret: 15 })
    expect(getDraft()).toBe('fix the header ')
    expect(store.isSlashOpen).toBe(false)
  })

  it('picking /plan, /build, /local and /worktree switches the modes', () => {
    store.applySlash(slashItemsFor('plan')[0], '/plan', 5)
    expect(store.isPlanMode).toBe(true)
    store.applySlash(slashItemsFor('build')[0], '/build', 6)
    expect(store.isPlanMode).toBe(false)
    store.applySlash(slashItemsFor('worktree')[0], '/worktree', 9)
    expect(store.mode).toBe('worktree')
    store.applySlash(slashItemsFor('local')[0], '/local', 6)
    expect(store.mode).toBe('local')
  })

  it('cuts the token out of the middle of a prompt', () => {
    expect(textWithoutSlash('fix /plan the header', 4, 9)).toEqual({ text: 'fix  the header', caret: 4 })
  })

  it('lists the labels and marks the ones already on the ticket', () => {
    tags.push(tag('t1', 'urgent'), tag('t2', 'design'))

    expect(slashItemsFor('urg')[0]).toMatchObject({ kind: 'label', labelId: 't1', isOn: false })
    expect(slashItemsFor('urg', ['t1'])[0]).toMatchObject({ labelId: 't1', isOn: true })
    expect(slashItemsFor('design').map((i) => i.label)).toEqual(['design'])
  })

  it('picking "/urgent" toggles the label on, then off, and cuts the token out', () => {
    tags.push(tag('t1', 'urgent'))
    const text = 'fix the header /urgent'
    store.syncSlash(text, text.length)

    const next = store.applySlash(store.activeSlashItem!, text, text.length)

    expect(store.labelIds).toEqual(['t1'])
    expect(next).toEqual({ text: 'fix the header ', caret: 15 })
    expect(store.isSlashOpen).toBe(false)

    store.applySlash(slashItemsFor('urgent', store.labelIds)[0], '/urgent', 7)
    expect(store.labelIds).toEqual([])
  })

  it('re-renders the menu when a listed label is toggled elsewhere', () => {
    tags.push(tag('t1', 'urgent'))
    store.syncSlash('/urgent', 7)
    expect(store.slashItems[0].isOn).toBe(false)

    store.toggleLabel('t1')
    store.syncSlash('/urgent', 7)

    expect(store.slashItems[0].isOn).toBe(true)
  })
})

describe('the composer labels', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    projects.length = 0
    tags.length = 0
    store.clearLabels()
    branchesAt.mockResolvedValue([])
    setDraft('')
  })

  it('toggles a label on and off', () => {
    store.toggleLabel('t1')
    store.toggleLabel('t2')
    expect(store.labelIds).toEqual(['t1', 't2'])
    expect(store.isLabelOn('t1')).toBe(true)

    store.toggleLabel('t1')
    expect(store.labelIds).toEqual(['t2'])
    expect(store.isLabelOn('t1')).toBe(false)
  })

  it('files the ticket with the picked labels as its tags', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    tags.push(tag('t1', 'urgent'), tag('t2', 'design'))
    await store.refresh()
    store.toggleLabel('t2')

    await store.submit('fix the header')

    const task = upsert.mock.calls[0][0] as DailyPlanTask
    expect(task.tagIds).toEqual(['t2'])
  })

  it('snapshots the labels on refresh and drops a picked one that was deleted', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    tags.push(tag('t1', 'urgent'), tag('t2', 'design'))
    await store.refresh()
    store.toggleLabel('t1')
    store.toggleLabel('t2')
    expect(store.labels.map((t) => t.name)).toEqual(['urgent', 'design'])

    tags.splice(0, 1) // "urgent" deleted on the board
    await store.refresh()

    expect(store.labelIds).toEqual(['t2'])
    expect(store.selectedLabels.map((t) => t.name)).toEqual(['design'])
  })
})

const CREATED_PREAMBLE =
  'This work is PianoPal PM ticket ALP-42. The ticket is already created, In Progress and linked to this terminal. Use the pm-ticket skill for its status changes. Do not create another ticket.'
const KEY_PREAMBLE =
  'Run "/ticket-start PP-12" first: it links the ticket to this terminal and moves it to In Progress. This work comes from PianoPal PM ticket PP-12. Before you start, read it with the pianopal-pm tools (pm_list_projects, then find it with pm_list_tasks or pm_get_task) and use its title, description and checklist as the requirements, together with the request below.'

describe('buildPmPreamble', () => {
  it('is empty when no ticket is involved', () => {
    expect(buildPmPreamble({ createdKey: null, isLinked: false, existingKey: '' })).toBe('')
    expect(buildPmPreamble({ createdKey: null, isLinked: false, existingKey: '   ' })).toBe('')
  })

  it('names the ticket that was created for the work', () => {
    expect(buildPmPreamble({ createdKey: 'ALP-42', isLinked: true, existingKey: '' })).toBe(CREATED_PREAMBLE)
    expect(buildPmPreamble({ createdKey: 'ALP-42', isLinked: true, existingKey: '   ' })).toBe(CREATED_PREAMBLE)
  })

  it('tells Claude to link the ticket itself when the link could not be written', () => {
    const text = buildPmPreamble({ createdKey: 'ALP-42', isLinked: false, existingKey: '' })
    expect(text).toContain('Run "/ticket-start ALP-42" first')
    expect(text).toContain('Do not create another ticket.')
    expect(text).not.toContain('linked to this terminal. Use')
  })

  it('starts an existing ticket by its key, trimmed', () => {
    expect(buildPmPreamble({ createdKey: null, isLinked: false, existingKey: '  PP-12 ' })).toBe(KEY_PREAMBLE)
  })

  it('lets an existing key win over a created one', () => {
    expect(buildPmPreamble({ createdKey: 'ALP-42', isLinked: true, existingKey: 'PP-12' })).toBe(KEY_PREAMBLE)
  })
})

describe('the work status and PM entries', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projects.length = 0
    tags.length = 0
    store.clearLabels()
    store.closeSlash()
    store.projectId = null
    store.mode = 'local'
    store.isPlanMode = false
    store.clearStatus()
    store.isCreatePmTicket = false
    store.isPmTicketMode = false
    store.setPmTicketKey('')
    setDraft('')
    branchesAt.mockResolvedValue([])
  })

  it('lists one status entry per configured status, filtered by the query', () => {
    expect(slashItemsFor('rev').map((i) => [i.kind, i.label])).toEqual([['status', 'Review']])
    const all = slashItemsFor('').filter((i) => i.kind === 'status')
    expect(all.map((i) => i.label)).toEqual(['Working on now', 'Review'])
    expect(all[1]).toMatchObject({ statusId: 'review', detail: 'Mark the new terminal as Review', isOn: false })
  })

  it('marks the status already on the ticket', () => {
    expect(slashItemsFor('review', [], { statusId: 'review' })[0]).toMatchObject({ statusId: 'review', isOn: true })
  })

  it('lists the PM entries and marks the ones switched on', () => {
    expect(slashItemsFor('pm-ticket').map((i) => i.id)).toEqual(['pm-ticket', 'create-pm-ticket'])
    expect(slashItemsFor('create-pm', [], { isCreatePmTicket: true })[0]).toMatchObject({
      kind: 'create-pm-ticket',
      detail: 'Open a PianoPal PM ticket before starting',
      isOn: true
    })
    expect(slashItemsFor('pm-ticket', [], { isPmTicketMode: true })[0]).toMatchObject({ kind: 'pm-ticket', isOn: true })
  })

  it('offers /ticket-create as another name for the /create-pm-ticket toggle', () => {
    const on = slashItemsFor('ticket-create', [], { isCreatePmTicket: true })
    expect(on.map((i) => [i.label, i.kind, i.isOn])).toEqual([['ticket-create', 'create-pm-ticket', true]])

    store.applySlash(slashItemsFor('ticket-create')[0], '/ticket-create', 14)
    expect(store.isCreatePmTicket).toBe(true)
    store.applySlash(slashItemsFor('create-pm-ticket')[0], '/create-pm-ticket', 17)
    expect(store.isCreatePmTicket).toBe(false)
  })

  it('picking a status from the "/" menu sets it and cuts the token out', () => {
    const text = '/rev'
    store.syncSlash(text, text.length)
    const next = store.applySlash(slashItemsFor('rev')[0], text, text.length)
    expect(store.statusId).toBe('review')
    expect(next.text).toBe('')
  })

  it('picking the current status again clears it', () => {
    store.setStatus('review')
    store.setStatus('review')
    expect(store.statusId).toBeNull()
  })

  it('picking another status replaces the current one', () => {
    store.setStatus('review')
    store.setStatus('now')
    expect(store.statusId).toBe('now')
    expect(store.selectedStatus).toMatchObject({ id: 'now', title: 'Working on now' })
  })

  it('ignores an id that is not configured', () => {
    store.setStatus('gone')
    expect(store.statusId).toBeNull()
  })

  it('reads a stored status as no status once it is no longer configured', () => {
    const saved = settings.workStatuses
    try {
      store.setStatus('review')
      settings.workStatuses = [{ id: 'now', title: 'Working on now', color: '#3b82f6' }]
      expect(store.selectedStatus).toBeNull()
    } finally {
      settings.workStatuses = saved
    }
  })

  it('sets the chosen status on the tab the ticket opened, and resets it after filing', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    openTaskInTerminal.mockResolvedValue('tab-7')
    store.setStatus('review')

    await store.submit('fix the header')

    expect(setTabWorkStatus).toHaveBeenCalledWith('tab-7', 'review')
    expect(store.statusId).toBeNull()
  })

  it('does not set a status when no tab was opened', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    openTaskInTerminal.mockResolvedValue(null)
    store.setStatus('review')

    await store.submit('fix the header')

    expect(setTabWorkStatus).not.toHaveBeenCalled()
  })

  it('tracks whether the PM key holds a non-blank key, and empties the key when its input is switched off', () => {
    store.togglePmTicketMode()
    store.setPmTicketKey('   ')
    expect(store.hasPmTicketKey).toBe(false)
    store.setPmTicketKey('PP-12')
    expect(store.hasPmTicketKey).toBe(true)
    expect(getPmTicketKeyDraft()).toBe('PP-12')

    store.togglePmTicketMode()
    expect(store.isPmTicketMode).toBe(false)
    expect(store.hasPmTicketKey).toBe(false)
    expect(getPmTicketKeyDraft()).toBe('')
  })

  it('sends the key instruction, and the key wins over the create request', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    openTaskInTerminal.mockResolvedValue('tab-1')
    store.toggleCreatePmTicket()
    store.togglePmTicketMode()
    store.setPmTicketKey('PP-12')

    await store.submit('fix the header')

    expect(openTaskInTerminal.mock.calls[0][3]).toMatchObject({ promptPreamble: KEY_PREAMBLE })
    expect(createTicket).not.toHaveBeenCalled()
    expect((upsert.mock.calls[0][0] as DailyPlanTask).issueKey).toBeUndefined()
  })

  it('adds no instruction when no PM choice is set', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    openTaskInTerminal.mockResolvedValue('tab-1')

    await store.submit('fix the header')

    expect(openTaskInTerminal.mock.calls[0][3].promptPreamble).toBeUndefined()
  })

  it('resets the PM choices once the ticket is filed', async () => {
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
    openTaskInTerminal.mockResolvedValue('tab-1')
    store.toggleCreatePmTicket()
    store.togglePmTicketMode()
    store.setPmTicketKey('PP-12')

    await store.submit('fix the header')

    expect(store.isCreatePmTicket).toBe(false)
    expect(store.isPmTicketMode).toBe(false)
    expect(store.hasPmTicketKey).toBe(false)
    expect(getPmTicketKeyDraft()).toBe('')
  })
})

describe('the model, effort and ultrathink picks', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    projects.length = 0
    branchesAt.mockResolvedValue([])
    promptConfirm.mockResolvedValue(true)
    setDraft('')
    resetTicketMeta()
    store.projectId = null
    store.branches = []
    store.setModel(null)
    store.setEffort(null)
    store.isUltrathink = false
    projects.push(project('p1', 'alpha', 'ALP'))
    await store.refresh()
  })

  it('starts on Claude defaults with ultrathink off', () => {
    expect(store.model).toBeNull()
    expect(store.effort).toBeNull()
    expect(store.isUltrathink).toBe(false)
  })

  it('passes the picks to the terminal launch', async () => {
    store.setModel('opus')
    store.setEffort('max')
    store.toggleUltrathink()

    await store.submit('fix the header')

    expect(openTaskInTerminal).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Function),
      false,
      expect.objectContaining({ model: 'opus', effort: 'max', isUltrathink: true })
    )
  })

  it('resets the effort to Default when the new model does not accept it', () => {
    store.setModel('opus')
    store.setEffort('max')

    store.setModel('sonnet')

    expect(store.model).toBe('sonnet')
    expect(store.effort).toBeNull()
  })

  it('keeps the effort when the new model accepts it', () => {
    store.setModel('opus')
    store.setEffort('max')

    store.setModel('fable')

    expect(store.effort).toBe('max')
  })

  it('ignores an effort the current model does not accept', () => {
    store.setModel('haiku')

    store.setEffort('max')

    expect(store.effort).toBeNull()
  })

  it('returns the effort to Default', () => {
    store.setModel('opus')
    store.setEffort('high')

    store.setEffort(null)

    expect(store.effort).toBeNull()
  })

  it('keeps the picks across submits', async () => {
    store.setModel('opus')
    store.setEffort('high')
    store.toggleUltrathink()

    await store.submit('fix the header')

    expect(store.model).toBe('opus')
    expect(store.effort).toBe('high')
    expect(store.isUltrathink).toBe(true)
  })
})

describe('creating the PM ticket first', () => {
  const TICKET = {
    key: 'ALP-42',
    taskId: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222',
    release: '3.0.0',
    title: 'Add a settings screen',
    slug: 'Add settings screen'
  }
  const { title: _title, slug: _slug, ...LINK } = TICKET
  const TIMEOUT = { ok: false, reason: 'timeout', message: 'It took too long.' }
  const TEXT = 'please build the new settings screen'

  const requestOf = (call: number) => createTicket.mock.calls[call][0]
  const filedTask = (): DailyPlanTask => upsert.mock.calls[0][0]
  const launchOf = (call: number): TabLaunch & { promptPreamble?: string } => openTaskInTerminal.mock.calls[call][3]
  const answers = (...values: boolean[]): void => values.forEach((value) => promptConfirm.mockResolvedValueOnce(value))
  const titles = (): string[] => promptConfirm.mock.calls.map(([dialog]) => dialog.title)

  beforeEach(async () => {
    vi.clearAllMocks()
    projects.length = 0
    tags.length = 0
    store.clearLabels()
    attachmentsStore.clear()
    branchesAt.mockResolvedValue(['main', 'develop'])
    promptConfirm.mockResolvedValue(true)
    openTaskInTerminal.mockResolvedValue('tab-1')
    createTicket.mockResolvedValue({ ok: true, ticket: TICKET })
    writeLink.mockResolvedValue(true)
    listWorktrees.mockResolvedValue({ root: '/repos/alpha', worktrees: [] })
    tasks.length = 0
    attempts.length = 0
    store.setShown(true)
    projects.push(project('p1', 'alpha', 'ALP'), project('p2', 'beta', 'BET'))
    store.projectId = null
    store.setMode('worktree')
    store.clearStatus()
    store.isPmTicketMode = false
    store.setPmTicketKey('')
    resetTicketMeta()
    setDraft('')
    await store.refresh()
    setDraft(TEXT)
    syncTitleFromPrompt(TEXT)
    store.isCreatePmTicket = true
  })

  it('asks for the ticket with everything the run needs, before anything is filed', async () => {
    store.setBaseBranch('develop')
    createTicket.mockImplementation(async () => {
      expect(upsert).not.toHaveBeenCalled()
      expect(openTaskInTerminal).not.toHaveBeenCalled()
      return { ok: true, ticket: TICKET }
    })

    await store.submit(TEXT)

    expect(createTicket).toHaveBeenCalledTimes(1)
    expect(requestOf(0)).toEqual({
      cwd: '/repos/alpha',
      request: TEXT,
      title: 'please build the new',
      projectKey: 'ALP',
      base: 'develop',
      ref: expect.stringMatching(/^task-/),
      retrySince: null
    })
  })

  it('sends the attachment paths along with the text', async () => {
    writePastedImage.mockResolvedValue('/tmp/batch/image-1.png')
    await attachmentsStore.add([
      { name: 'clip', type: 'image/png', arrayBuffer: async () => new Uint8Array([1]).buffer } as unknown as File
    ])
    await store.submit(TEXT)
    expect(requestOf(0).request).toBe(`${TEXT}\n\nAttached image:\nimage-1: /tmp/batch/image-1.png`)
  })

  it('files the task under the ticket, keeps the original text and launches it', async () => {
    await expect(store.submit(TEXT)).resolves.toBe(true)

    expect(filedTask()).toMatchObject({
      id: requestOf(0).ref,
      issueKey: 'ALP-42',
      isBoardKey: true,
      title: 'Add a settings screen',
      description: TEXT,
      worktreeSlug: 'add-settings-screen'
    })
    const [task, , isWorktree, opts] = openTaskInTerminal.mock.calls[0]
    expect(task).toBe(filedTask())
    expect(isWorktree).toBe(true)
    expect(opts.promptPreamble).toBe(CREATED_PREAMBLE)
    expect(store.isCreatePmTicket).toBe(false)
    expect(getDraft()).toBe('')
  })

  it('writes the link under the id the pane will get, before the terminal opens', async () => {
    openTaskInTerminal.mockImplementation(async () => {
      expect(writeLink).toHaveBeenCalledTimes(1)
      return 'tab-1'
    })
    await store.submit(TEXT)
    const paneStableId = launchOf(0).paneStableId
    expect(paneStableId).toMatch(/^[0-9a-f-]{36}$/)
    expect(writeLink).toHaveBeenCalledWith(paneStableId, LINK)
    expect(pushNotification).not.toHaveBeenCalled()
  })

  it.each([
    ['is refused', () => writeLink.mockResolvedValue(false)],
    ['fails', () => writeLink.mockRejectedValue(new Error('ipc gone'))]
  ])('does not claim a link when writing it %s', async (_name, arrange) => {
    arrange()
    await expect(store.submit(TEXT)).resolves.toBe(true)
    expect(launchOf(0).promptPreamble).toContain('Run "/ticket-start ALP-42" first')
    expect(pushNotification.mock.calls[0][1]).toBe('ALP-42 is not linked to its terminal')
  })

  it('works the same in local mode', async () => {
    store.setMode('local')
    await store.submit(TEXT)
    expect(filedTask().issueKey).toBe('ALP-42')
    expect(openTaskInTerminal.mock.calls[0][2]).toBe(false)
  })

  it('keeps a branch typed by hand, and only that', async () => {
    setBranchDraft('my branch')
    await store.submit(TEXT)
    expect(filedTask().worktreeSlug).toBe('my-branch')

    vi.clearAllMocks()
    store.isCreatePmTicket = true
    setBranchDraft('my branch')
    setTitleDraft('another title') // re-derives the branch, so it is no longer hand-typed
    await store.submit(TEXT)
    expect(filedTask().worktreeSlug).toBe('add-settings-screen')
  })

  it('reports progress for the whole wait, refuses a second submit and keeps the picks on a re-show', async () => {
    let answer!: (result: unknown) => void
    createTicket.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    store.setBaseBranch('develop')

    const pending = store.submit(TEXT)
    await vi.waitFor(() => expect(store.isCreatingTicket).toBe(true))
    await expect(store.submit(TEXT)).resolves.toBe(false)
    await store.refresh()
    expect(store.baseBranch).toBe('develop')

    answer({ ok: true, ticket: TICKET })
    await pending
    expect(store.isCreatingTicket).toBe(false)
    expect(createTicket).toHaveBeenCalledTimes(1)
  })

  it('opens and files nothing on a failure, and keeps the draft and every pick', async () => {
    tags.push(tag('t1', 'urgent'))
    store.toggleLabel('t1')
    store.setStatus('review')
    store.setBaseBranch('develop')
    writePastedImage.mockResolvedValue('/tmp/batch/image-1.png')
    await attachmentsStore.add([
      { name: 'clip', type: 'image/png', arrayBuffer: async () => new Uint8Array([1]).buffer } as unknown as File
    ])
    setBranchDraft('my-branch')
    createTicket.mockResolvedValue(TIMEOUT)

    await expect(store.submit(TEXT)).resolves.toBe(false)

    expect(upsert).not.toHaveBeenCalled()
    expect(openTaskInTerminal).not.toHaveBeenCalled()
    expect(promptConfirm.mock.calls[0][0]).toMatchObject({
      title: 'Ticket not created',
      message: expect.stringContaining('It took too long.')
    })
    expect(getDraft()).toBe(TEXT)
    expect(getTitleDraft()).toBe('please build the new')
    expect(getBranchDraft()).toBe('my-branch')
    expect(attachmentsStore.items).toHaveLength(1)
    expect(store).toMatchObject({
      isCreatePmTicket: true,
      statusId: 'review',
      baseBranch: 'develop',
      mode: 'worktree',
      isBusy: false,
      isCreatingTicket: false
    })
    expect(store.isLabelOn('t1')).toBe(true)
    // Leaving the start screen and coming back re-reads the branches, not the pick.
    await store.refresh()
    expect(store.baseBranch).toBe('develop')
  })

  it('treats a rejected call like any other failure', async () => {
    createTicket.mockRejectedValue(new Error('ipc gone'))
    await expect(store.submit(TEXT)).resolves.toBe(false)
    expect(promptConfirm).toHaveBeenCalledTimes(1)
    expect(store.isBusy).toBe(false)
  })

  it('retries with the same ref and the time of the first try, also after the text changed', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'))
      createTicket.mockResolvedValueOnce(TIMEOUT).mockResolvedValueOnce(TIMEOUT)
      await store.submit(TEXT)
      vi.setSystemTime(new Date('2026-01-02T03:10:00.000Z'))
      setDraft(TEXT + ' please')
      await store.submit(TEXT + ' please')
      vi.setSystemTime(new Date('2026-01-02T03:20:00.000Z'))
      await store.submit(TEXT + ' please')
    } finally {
      vi.useRealTimers()
    }

    const ref = requestOf(0).ref
    expect([0, 1, 2].map((i) => requestOf(i).ref)).toEqual([ref, ref, ref])
    expect([0, 1, 2].map((i) => requestOf(i).retrySince)).toEqual([
      null,
      '2026-01-02T03:04:05.000Z',
      '2026-01-02T03:04:05.000Z'
    ])
    expect(filedTask().id).toBe(ref)
  })

  it('starts over with a new ref after a success', async () => {
    createTicket.mockResolvedValueOnce(TIMEOUT)
    await store.submit(TEXT)
    await store.submit(TEXT)
    store.isCreatePmTicket = true
    await store.submit('the next piece of work')

    expect(requestOf(2).ref).not.toBe(requestOf(0).ref)
    expect(requestOf(2).retrySince).toBeNull()
  })

  it('keeps an unfinished attempt when the draft is emptied, and asks before leaving it', async () => {
    createTicket.mockResolvedValueOnce(TIMEOUT)
    await store.submit(TEXT)
    promptConfirm.mockClear()
    setDraft('')
    answers(false, true) // not the same work; yes, a new ticket
    await store.submit('something else')

    expect(titles()).toEqual(['Is this the same work?', 'Create a new ticket?'])
    expect(requestOf(1).ref).not.toBe(requestOf(0).ref)
    expect(requestOf(1).retrySince).toBeNull()
  })

  it('creates nothing when both questions are dismissed', async () => {
    createTicket.mockResolvedValueOnce(TIMEOUT)
    await store.submit(TEXT)
    answers(false, false)
    await expect(store.submit('something else')).resolves.toBe(false)
    expect(createTicket).toHaveBeenCalledTimes(1)
    expect(attempts).toMatchObject([{ id: 'ALP', text: TEXT, created: null }])
  })

  it('asks nothing for the same text', async () => {
    createTicket.mockResolvedValueOnce(TIMEOUT)
    await store.submit(TEXT)
    promptConfirm.mockClear()
    await store.submit(TEXT)
    expect(promptConfirm).not.toHaveBeenCalled()
    expect(requestOf(1).ref).toBe(requestOf(0).ref)
  })

  it.each(['invalid_request', 'project_path', 'spawn_failed', 'command_not_found'])(
    'forgets a try that cannot have created anything (%s), so an edit needs no question',
    async (reason) => {
      createTicket.mockResolvedValueOnce({ ok: false, reason, message: 'No.' })
      await store.submit(TEXT)
      expect(attempts).toEqual([])
      promptConfirm.mockClear()
      await store.submit('something else')
      expect(promptConfirm).not.toHaveBeenCalled()
      expect(requestOf(1).retrySince).toBeNull()
    }
  )

  it('keeps an unknown outcome when a later try could not even start', async () => {
    createTicket.mockResolvedValueOnce(TIMEOUT).mockResolvedValueOnce({ ok: false, reason: 'spawn_failed', message: 'No.' })
    await store.submit(TEXT)
    await store.submit(TEXT)
    await store.submit(TEXT)
    expect(requestOf(2)).toMatchObject({ ref: requestOf(0).ref, retrySince: expect.any(String) })
  })

  it('stores the attempt before the run starts and drops it once the terminal is open', async () => {
    createTicket.mockImplementation(async (req: { ref: string }) => {
      expect(attempts).toMatchObject([{ id: 'ALP', ref: req.ref, text: TEXT, created: null }])
      return { ok: true, ticket: TICKET }
    })
    openTaskInTerminal.mockImplementation(async () => {
      expect(attempts).toMatchObject([{ id: 'ALP', created: { key: 'ALP-42' } }])
      return 'tab-1'
    })
    await store.submit(TEXT)
    expect(createTicket).toHaveBeenCalledTimes(1)
    expect(openTaskInTerminal).toHaveBeenCalledTimes(1)
    expect(attempts).toEqual([])
  })

  it('continues an attempt restored after a restart', async () => {
    attempts.push({ id: 'ALP', ref: 'task-old', firstTryAt: '2026-01-02T03:04:05.000Z', text: TEXT, created: null })
    await store.submit(TEXT)
    expect(requestOf(0)).toMatchObject({ ref: 'task-old', retrySince: '2026-01-02T03:04:05.000Z' })
  })

  describe('with an unfinished attempt in another project', () => {
    const other: PmTicketAttempt = {
      id: 'BET',
      ref: 'task-bet',
      firstTryAt: '2026-01-02T03:04:05.000Z',
      text: TEXT,
      created: null
    }

    it('says so first, and creates nothing when the user backs out', async () => {
      attempts.push({ ...other, ref: 'task-bet-1' })
      answers(false)
      await expect(store.submit(TEXT)).resolves.toBe(false)
      expect(titles()).toEqual(['Create a ticket in ALP?'])
      expect(createTicket).not.toHaveBeenCalled()
      expect(attempts).toHaveLength(1)
    })

    it('keeps the other attempt, and asks only once about it', async () => {
      attempts.push({ ...other, ref: 'task-bet-2', created: { ...TICKET, key: 'BET-7' } })
      await store.submit(TEXT)
      expect(promptConfirm.mock.calls[0][0].message).toContain('BET-7')
      expect(requestOf(0).ref).not.toBe('task-bet-2')
      expect(attempts).toMatchObject([{ id: 'BET', ref: 'task-bet-2' }])

      store.isCreatePmTicket = true
      await store.submit('the next piece of work')
      expect(promptConfirm).toHaveBeenCalledTimes(1)
    })
  })

  describe('when the ticket exists but its terminal does not open', () => {
    beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}))
    afterEach(() => vi.restoreAllMocks())

    it.each([
      ['throws', () => openTaskInTerminal.mockRejectedValueOnce(new Error('spawn failed'))],
      ['opens nothing', () => openTaskInTerminal.mockResolvedValueOnce(null)]
    ])('says so, keeps the draft and reuses the ticket (launch %s)', async (_name, arrange) => {
      arrange()
      await expect(store.submit(TEXT)).resolves.toBe(false)
      expect(titles()).toEqual(['Ticket ALP-42 was created, but the terminal did not open'])
      expect(getDraft()).toBe(TEXT)
      expect(store).toMatchObject({ isCreatePmTicket: true, isBusy: false })
      expect(attempts).toMatchObject([{ created: { key: 'ALP-42' } }])

      await expect(store.submit(TEXT)).resolves.toBe(true)
      expect(createTicket).toHaveBeenCalledTimes(1)
      expect(tasks).toHaveLength(1)
      expect(tasks[0]).toMatchObject({ id: requestOf(0).ref, issueKey: 'ALP-42' })
      expect(attempts).toEqual([])
    })

    it('asks whether an edited text is for that ticket', async () => {
      openTaskInTerminal.mockResolvedValueOnce(null)
      await store.submit(TEXT)
      promptConfirm.mockClear()
      await store.submit(TEXT + ' please')
      expect(titles()).toEqual(['Use ticket ALP-42?'])
      expect(createTicket).toHaveBeenCalledTimes(1)
    })

    it('creates another ticket for new work, with a ref of its own', async () => {
      openTaskInTerminal.mockResolvedValueOnce(null)
      await store.submit(TEXT)
      answers(false, true)
      await store.submit('something else')
      expect(requestOf(1).ref).not.toBe(requestOf(0).ref)
      expect(requestOf(1).retrySince).toBeNull()
    })

    it('treats an error after the terminal opened as done', async () => {
      openTaskInTerminal.mockImplementationOnce(async (_task, _onChange, _isWorktree, opts: TabLaunch) => {
        opts.onOpened?.({ tabId: 'tab-1', paneId: 'pane-1', isBackground: false })
        throw new Error('sidebar refresh failed')
      })
      await expect(store.submit(TEXT)).resolves.toBe(true)
      expect(attempts).toEqual([])
      expect(promptConfirm).not.toHaveBeenCalled()
    })
  })

  describe('when the user has left the composer meanwhile', () => {
    it('opens behind, says the ticket is ready and is free again at once', async () => {
      store.setStatus('review')
      createTicket.mockImplementation(async () => {
        store.setShown(false)
        return { ok: true, ticket: TICKET }
      })
      // The launch goes on (setup scripts) long after the tab is there.
      openTaskInTerminal.mockImplementation((_task, _onChange, _isWorktree, opts: TabLaunch) => {
        const isBackground = opts.isBackground?.() ?? false
        opts.onOpened?.({ tabId: 'tab-9', paneId: 'pane-9', isBackground })
        return new Promise(() => {})
      })

      await expect(store.submit(TEXT)).resolves.toBe(true)

      expect(launchOf(0).isBackground?.()).toBe(true)
      expect(pushNotification.mock.calls[0].slice(0, 4)).toEqual(['pane-9', 'ALP-42', '', 'ALP-42 is ready'])
      expect(notify).toHaveBeenCalledWith('Crafterm', 'ALP-42 is ready', 'pane-9')
      expect(setTabWorkStatus).toHaveBeenCalledWith('tab-9', 'review')
      expect(store.isBusy).toBe(false)
      expect(getDraft()).toBe('')
    })

    it('opens in front, without a notification, when the composer is still there', async () => {
      await store.submit(TEXT)
      expect(launchOf(0).isBackground?.()).toBe(false)
      expect(notify).not.toHaveBeenCalled()
    })

    it('reports a failure as a notification instead of a dialog', async () => {
      createTicket.mockImplementation(async () => {
        store.setShown(false)
        return TIMEOUT
      })
      await store.submit(TEXT)
      expect(promptConfirm).not.toHaveBeenCalled()
      expect(pushNotification.mock.calls[0]).toMatchObject(['', 'Ticket not created', '', expect.stringContaining('too long')])
      expect(getDraft()).toBe(TEXT)
    })
  })

  describe('the branch of a ticket', () => {
    const otherTask = (worktreeSlug: string, issueKey = 'ALP-42'): DailyPlanTask =>
      ({ id: 'other', title: 'x', issueKey, worktreeSlug }) as DailyPlanTask

    it('gets a number when another task, a branch or a worktree has the name', async () => {
      tasks.push(otherTask('add-settings-screen'))
      branchesAt.mockResolvedValue(['main', 'alp-42-add-settings-screen-2'])
      listWorktrees.mockResolvedValue({
        root: '/repos/alpha',
        worktrees: [{ path: '/repos/worktrees/ALP-42-add-settings-screen-3', branch: null }]
      })
      await store.submit(TEXT)
      expect(filedTask().worktreeSlug).toBe('add-settings-screen-4')
    })

    it('is entered again by a retry of the same task', async () => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      openTaskInTerminal.mockRejectedValueOnce(new Error('spawn failed'))
      await store.submit(TEXT)
      branchesAt.mockResolvedValue(['main', 'ALP-42-add-settings-screen'])
      await store.submit(TEXT)
      expect(tasks[0].worktreeSlug).toBe('add-settings-screen')
    })

    it('opens no worktree when git cannot say which names are taken', async () => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {})
      listWorktrees.mockRejectedValue(new Error('git failed'))
      await expect(store.submit(TEXT)).resolves.toBe(false)
      expect(openTaskInTerminal).not.toHaveBeenCalled()

      store.setMode('local')
      await expect(store.submit(TEXT)).resolves.toBe(true)
    })
  })

  it('creates no ticket with the toggle off', async () => {
    store.isCreatePmTicket = false
    await store.submit(TEXT)
    expect(createTicket).not.toHaveBeenCalled()
    expect(writeLink).not.toHaveBeenCalled()
    expect(filedTask().isBoardKey).toBeUndefined()
  })
})
