import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { newPromptState } from '@core/services/terminal.manager/terminal.manager.utils'
import type { PaneTerminal } from '@core/services/terminal.manager/terminal.manager.types'
import type { SlackJobPlace, SlackJobReason, SlackTicketPanes } from '@services/slack/slack.types'
import { WorkLinks } from '@services/work-link/work-link.service'
import type { WorkLinkFailure, WorkLinkSavedState, WorkLinkStart } from '@services/work-link/work-link.types'

const refOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const linkOf = (n: number, key = `MPW-${n}`): string => `crafterm://work/${key}?ref=${refOf(n)}`
const PATHS = ['/repos/pianopal']
const MINUTE = 60_000

// Crafterm with a window and terminals that do what a test says.
class World {
  statePath = join(mkdtempSync(join(tmpdir(), 'work-link-')), 'state', 'work-links.json')
  isReady = true
  isShuttingDown = false
  place: SlackJobPlace | SlackJobReason = { path: '/repos/pianopal', base: 'abc' }
  onPlace: () => void = () => {}
  slack = { starting: 0, running: 0 }
  slackPanes: SlackTicketPanes = { starting: [], running: [] }
  linked: string[] = []
  readonly starts: WorkLinkStart[] = []
  readonly asked: string[] = []
  readonly revealed: string[][] = []
  readonly failures: WorkLinkFailure[] = []
  readonly prompts = new Map<string, string>()
  readonly placed: unknown[][] = []
  readonly foreground = new Map<string, string>() // of the open terminals
  startedAt = 0 // of every terminal
  readonly opened = vi.fn()
  readonly shown = vi.fn()
  readonly removeAllPrompts = vi.fn()
  service = this.newService()

  newService(): WorkLinks {
    const service = new WorkLinks({
      statePath: () => this.statePath,
      window: {
        isReady: () => this.isReady,
        open: this.opened,
        show: this.shown,
        ask: ({ key }) => void this.asked.push(key),
        start: (start) => void this.starts.push(start),
        reveal: (ids) => void this.revealed.push(ids),
        failed: (failure) => void this.failures.push(failure)
      },
      writePrompt: (id, prompt) => {
        this.prompts.set(id, prompt)
        return `/state/${id}.txt`
      },
      removePrompt: (id) => void this.prompts.delete(id),
      removeAllPrompts: this.removeAllPrompts,
      place: async (...args) => {
        this.placed.push(args)
        this.onPlace()
        return this.place
      },
      terminal: (id) => this.terminal(id),
      linkedPanes: () => this.linked,
      slackSessions: () => this.slack,
      slackPanes: () => this.slackPanes,
      isShuttingDown: () => this.isShuttingDown,
      now: Date.now
    })
    service.start()
    return service
  }

  private terminal(id: string): PaneTerminal | null {
    const foreground = this.foreground.get(id)
    if (!foreground) return null
    return { startedAt: this.startedAt, foreground: () => foreground, write: () => {}, dismiss: () => {}, prompt: newPromptState }
  }

  saved(): WorkLinkSavedState {
    return JSON.parse(readFileSync(this.statePath, 'utf8'))
  }

  restart(): void {
    this.service.dispose()
    this.service = this.newService()
  }

  // The window opens the session, and Claude runs in it one round later.
  async run(n: number, key?: string): Promise<string> {
    this.service.open(linkOf(n, key))
    const place = await this.service.prepare(refOf(n), PATHS)
    if (!place) throw new Error('not started')
    this.foreground.set(place.paneStableId, 'claude')
    this.service.opened(refOf(n), true)
    await vi.advanceTimersByTimeAsync(3_000)
    return place.paneStableId
  }
}

let world: World
let logs: string[]
beforeEach(() => {
  vi.useFakeTimers()
  logs = []
  for (const level of ['info', 'warn'] as const) vi.spyOn(console, level).mockImplementation((line: string) => void logs.push(line))
  world = new World()
})
afterEach(() => {
  world.service.dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the first link', () => {
  it('asks once, and starts at once after "Always allow", also after a restart', async () => {
    world.service.open(linkOf(1))
    world.service.open(linkOf(2, 'MPW-1'))
    expect([world.asked, world.starts, world.failures]).toEqual([['MPW-1'], [], []])
    expect(world.shown).toHaveBeenCalled()
    expect(logs).toContain(`[work-link] ${refOf(2)} dropped: question_open`)

    world.service.answer(true)
    expect(world.starts).toEqual([{ ref: refOf(1), paneStableIds: [] }])
    expect([world.service.status(), world.saved().isAllowed]).toEqual([{ isAllowed: true }, true])

    world.restart()
    world.service.open(linkOf(3))
    expect(world.asked).toHaveLength(1)
    expect(world.starts.at(-1)?.ref).toBe(refOf(3))
  })

  it('starts nothing after "Not now", and says where to change it the next time', () => {
    world.service.open(linkOf(1))
    world.service.answer(false)
    expect(world.failures).toEqual([])
    world.restart()
    world.service.open(linkOf(2))
    expect(world.asked).toHaveLength(1)
    expect(world.starts).toEqual([])
    expect(world.failures).toEqual([{ key: 'MPW-2', reason: 'off' }])
  })

  it('asks again with the next link when the question was closed without an answer', () => {
    world.service.open(linkOf(1))
    world.service.answer(null)
    expect([world.starts, world.failures, logs.at(-1)]).toEqual([[], [], `[work-link] ${refOf(1)} dropped: put_off`])
    world.restart()
    world.service.open(linkOf(2))
    expect(world.asked).toEqual(['MPW-1', 'MPW-2'])
  })

  it('says so to a link of another ticket while the question is open', () => {
    world.service.open(linkOf(1))
    world.service.open(linkOf(2))
    expect([world.asked, world.starts, world.failures]).toEqual([['MPW-1'], [], [{ key: 'MPW-2', reason: 'question_open' }]])
    world.service.setAllowed(true)
    world.service.open(linkOf(3))
    expect(world.starts).toMatchObject([{ ref: refOf(3) }])
  })

  it('takes an answer only for a question', () => {
    world.service.answer(true)
    expect(world.service.status()).toEqual({ isAllowed: false })
  })

  it('starts nothing when the answer cannot be stored', () => {
    writeFileSync(join(world.statePath, '..', '..', 'file'), '')
    world.statePath = join(world.statePath, '..', '..', 'file', 'x.json')
    world.service.open(linkOf(1))
    world.service.answer(true)
    expect([world.starts, world.failures]).toEqual([[], [{ key: 'MPW-1', reason: 'not_stored' }]])
    expect(world.service.status()).toEqual({ isAllowed: false })
  })
})

describe('a link', () => {
  beforeEach(() => void world.service.setAllowed(true))

  it('gets a place from the key alone, and runs once Claude is in the terminal', async () => {
    world.service.open(linkOf(105))
    const place = await world.service.prepare(refOf(105), PATHS)
    expect(place).toEqual({
      path: '/repos/pianopal',
      base: 'abc',
      branch: expect.stringMatching(/^MPW-105-[0-9a-f]{6}$/),
      title: 'MPW-105',
      paneStableId: expect.any(String),
      promptFile: `/state/${place?.paneStableId}.txt`
    })
    expect(world.placed).toEqual([['Musicpal-Inc/pianopal', place?.branch, PATHS]])
    const prompt = world.prompts.get(place?.paneStableId ?? '')
    expect(prompt).toContain('do the work of ticket MPW-105.')
    expect(JSON.stringify([place, prompt])).not.toContain(refOf(105))
    expect(world.saved().links).toMatchObject([{ ref: refOf(105), key: 'MPW-105', state: 'starting' }])

    world.foreground.set(place?.paneStableId ?? '', 'zsh')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(world.saved().links[0].state).toBe('starting')
    world.foreground.set(place?.paneStableId ?? '', 'claude')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(world.saved().links[0].state).toBe('running')
    expect([world.prompts.size, world.failures, vi.getTimerCount()]).toEqual([0, [], 0])
  })

  it('goes to the repository of the app for MPM', async () => {
    world.service.open(linkOf(1, 'MPM-1'))
    await world.service.prepare(refOf(1), PATHS)
    expect(world.placed[0][0]).toBe('Musicpal-Inc/pianopal-swift')
  })

  it('that has another form is dropped, and its text is not in the log', () => {
    world.service.open('crafterm://work/EVILWORD?ref=x')
    world.service.open(`crafterm://work/MPW-1?ref=EVILWORD`)
    world.service.open({ EVILWORD: 1 })
    expect(logs).toEqual([
      '[work-link] link dropped: bad_key',
      '[work-link] link dropped: bad_ref',
      '[work-link] link dropped: bad_address'
    ])
    expect([world.starts, world.failures, world.opened.mock.calls]).toEqual([[], [], []])
  })

  it('that is refused opens no window, and says why once in a while', async () => {
    for (const n of [1, 2, 3]) world.service.open(linkOf(n, 'XYZ-1'))
    world.service.setAllowed(false)
    for (const n of [4, 5]) world.service.open(linkOf(n, 'MPW-1'))
    expect(world.failures).toEqual([{ key: 'XYZ-1', reason: 'unknown_project' }, { key: 'MPW-1', reason: 'off' }])
    expect(world.opened).not.toHaveBeenCalled()
    for (let n = 10; n < 100; n++) world.service.open(linkOf(n))
    expect(world.failures).toHaveLength(5)
    await vi.advanceTimersByTimeAsync(30_000)
    world.service.open(linkOf(6, 'MPW-1'))
    expect(world.failures).toHaveLength(6)
  })

  it('of an unknown project shows a message', () => {
    world.service.open(linkOf(1, 'XYZ-1'))
    expect([world.starts, world.failures]).toEqual([[], [{ key: 'XYZ-1', reason: 'unknown_project' }]])
    expect(logs).toContain(`[work-link] ${refOf(1)} failed: unknown_project`)
  })

  it('counts once: while it starts, after it ran and after a restart', async () => {
    world.service.open(linkOf(1))
    world.service.open(linkOf(1))
    expect(world.starts).toHaveLength(1)
    expect(await world.service.prepare(refOf(1), PATHS)).not.toBeNull()
    expect(await world.service.prepare(refOf(1), PATHS)).toBeNull()
    world.restart()
    world.starts.length = 0
    world.service.open(linkOf(1))
    world.service.open(linkOf(1, 'MPB-9'))
    expect(world.starts).toEqual([])
    expect(logs.filter((line) => line.endsWith('dropped: known_ref'))).toHaveLength(3)
  })

  it('offers the terminals where the ticket may be open, and starts nothing when the window shows one', async () => {
    const pane = await world.run(1, 'MPW-105')
    world.linked = ['linked-pane', pane]
    world.service.open(linkOf(2, 'MPW-105'))
    expect(world.starts.at(-1)).toEqual({ ref: refOf(2), paneStableIds: [pane, 'linked-pane'] })
    world.shown.mockClear()
    world.service.shown(refOf(2), false)
    expect(world.shown).toHaveBeenCalledTimes(1)
    expect(await world.service.prepare(refOf(2), PATHS)).toBeNull()
    await vi.advanceTimersByTimeAsync(3_000)
    expect([world.placed.length, world.starts.length, vi.getTimerCount()]).toEqual([1, 2, 0])
  })

  it('does not raise the main window over the one of its own that the session is in', async () => {
    world.linked = ['p']
    world.service.open(linkOf(1))
    world.service.shown(refOf(1), true)
    expect([world.shown.mock.calls.length, logs.at(-1)]).toEqual([0, `[work-link] ${refOf(1)} open session shown`])
  })

  it('that showed a session is used up, and the session is not shown again at once', async () => {
    world.linked = ['p']
    world.service.open(linkOf(1, 'MPW-105'))
    world.service.shown(refOf(1), false)
    for (const n of [1, 2, 3]) world.service.open(linkOf(n, 'MPW-105'))
    expect([world.starts.length, world.shown.mock.calls.length]).toEqual([1, 1])
    expect(logs.slice(-3)).toEqual([
      `[work-link] ${refOf(1)} dropped: known_ref`,
      `[work-link] ${refOf(2)} dropped: just_shown`,
      `[work-link] ${refOf(3)} dropped: just_shown`
    ])
    await vi.advanceTimersByTimeAsync(30_000)
    world.restart()
    world.service.open(linkOf(1, 'MPW-105'))
    expect(world.starts).toHaveLength(1)
    world.service.open(linkOf(4, 'MPW-105'))
    expect(world.starts).toHaveLength(2)
  })

  it('raises the window once for a ticket that is being started', async () => {
    world.service.open(linkOf(1, 'MPW-105'))
    for (const n of [2, 2, 3, 4]) world.service.open(linkOf(n, 'MPW-105'))
    expect([world.revealed.length, world.shown.mock.calls.length]).toEqual([1, 1])
  })

  it('takes no terminal in which Claude ended for the session, but one that was just opened again', async () => {
    const pane = await world.run(1, 'MPW-105')
    world.linked = ['not-loaded']
    world.foreground.set(pane, 'zsh')
    world.service.open(linkOf(2, 'MPW-105'))
    expect(world.starts.at(-1)?.paneStableIds).toEqual(['not-loaded'])
    world.service.shown(refOf(2), false)
    await vi.advanceTimersByTimeAsync(30_000)
    world.startedAt = Date.now() - 5_000
    world.service.open(linkOf(3, 'MPW-105'))
    expect(world.starts.at(-1)?.paneStableIds).toEqual([pane, 'not-loaded'])
  })

  it('does not take the terminal of a failed start for a session', async () => {
    world.place = 'worktree_failed'
    world.service.open(linkOf(1, 'MPW-105'))
    await world.service.prepare(refOf(1), PATHS)
    world.service.open(linkOf(2, 'MPW-105'))
    expect(world.starts.at(-1)).toEqual({ ref: refOf(2), paneStableIds: [] })
  })

  it('of a ticket that is being started shows that one', async () => {
    world.service.open(linkOf(1, 'MPW-105'))
    const place = await world.service.prepare(refOf(1), PATHS)
    world.service.open(linkOf(2, 'MPW-105'))
    expect(world.revealed).toEqual([[place?.paneStableId]])
    expect(world.starts).toHaveLength(1)
  })

  it('waits for a window that is still loading, and is offered again until it is taken', async () => {
    world.isReady = false
    world.service.open(linkOf(1))
    expect(world.opened).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect([world.starts, world.failures]).toEqual([[], []])
    world.isReady = true
    world.service.windowReady()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(world.starts).toHaveLength(3)
    expect(await world.service.prepare(refOf(1), PATHS)).not.toBeNull()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(world.starts).toHaveLength(3)
  })
})

describe('the limits', () => {
  beforeEach(() => void world.service.setAllowed(true))
  const prepare = async (n: number): Promise<boolean> => {
    world.service.open(linkOf(n))
    return (await world.service.prepare(refOf(n), PATHS)) !== null
  }

  it('are two starts at a time', async () => {
    expect([await prepare(1), await prepare(2), await prepare(3)]).toEqual([true, true, false])
    expect(world.failures).toEqual([{ key: 'MPW-3', reason: 'busy' }])
    // Nothing was started for it, so the same link may be clicked again.
    expect(world.saved().links).toHaveLength(2)
  })

  it('are five running sessions, and one whose Claude ended is none', async () => {
    const panes = [await world.run(1), await world.run(2), await world.run(3), await world.run(4), await world.run(5)]
    expect(await prepare(6)).toBe(false)
    world.foreground.set(panes[0], 'zsh')
    expect(await prepare(7)).toBe(true)
  })

  it.each([[{ starting: 2, running: 0 }], [{ starting: 0, running: 5 }], [{ starting: 1, running: 4 }]])('count the sessions from Slack: %j', async (slack) => {
    world.slack = slack
    expect(await prepare(1)).toBe(false)
  })
})

describe('a job from Slack', () => {
  beforeEach(() => void world.service.setAllowed(true))

  it('that starts the ticket is shown instead, and a running one is offered', () => {
    world.slackPanes = { starting: ['job-pane'], running: [] }
    world.service.open(linkOf(1))
    expect([world.starts, world.revealed]).toEqual([[], [['job-pane']]])
    world.slackPanes = { starting: [], running: ['job-pane'] }
    world.service.open(linkOf(2, 'MPW-2'))
    expect(world.starts).toEqual([{ ref: refOf(2), paneStableIds: ['job-pane'] }])
  })

  it('that took the ticket after the link did keeps it', async () => {
    world.service.open(linkOf(1))
    world.slackPanes = { starting: ['job-pane'], running: [] }
    expect(await world.service.prepare(refOf(1), PATHS)).toBeNull()
    expect([world.placed, world.failures, logs.at(-1)]).toEqual([[], [], `[work-link] ${refOf(1)} dropped: already_starting`])
  })

  it('learns which tickets links started, and how many', async () => {
    world.service.open(linkOf(1))
    expect([world.service.isTicketOpen('MPW-1'), world.service.sessions()]).toEqual([false, { starting: 0, running: 0 }])
    const place = await world.service.prepare(refOf(1), PATHS)
    expect([world.service.isTicketOpen('MPW-1'), world.service.sessions()]).toEqual([true, { starting: 1, running: 0 }])
    world.foreground.set(place?.paneStableId ?? '', 'claude')
    await vi.advanceTimersByTimeAsync(3_000)
    expect([world.service.isTicketOpen('MPW-1'), world.service.sessions()]).toEqual([true, { starting: 0, running: 1 }])
    world.foreground.clear()
    expect([world.service.isTicketOpen('MPW-1'), world.service.isTicketOpen('MPW-2')]).toEqual([false, false])
  })
})

describe('what goes wrong', () => {
  beforeEach(() => void world.service.setAllowed(true))
  const last = (): unknown => [world.failures.at(-1)?.reason, logs.at(-1), world.prompts.size]
  const failed = (reason: string): unknown => [reason, `[work-link] ${refOf(1)} failed: ${reason}`, 0]

  it.each([['unknown_repo'], ['worktree_failed']] as const)('%s', async (reason) => {
    world.place = reason
    world.service.open(linkOf(1))
    expect(await world.service.prepare(refOf(1), PATHS)).toBeNull()
    expect(last()).toEqual(failed(reason))
  })

  it('the window creates no worktree', async () => {
    world.service.open(linkOf(1))
    await world.service.prepare(refOf(1), PATHS)
    world.service.opened(refOf(1), false)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(last()).toEqual(failed('worktree_failed'))
  })

  it('Claude does not come, or its terminal is closed', async () => {
    world.service.open(linkOf(1))
    const place = await world.service.prepare(refOf(1), PATHS)
    world.foreground.set(place?.paneStableId ?? '', 'zsh')
    world.service.opened(refOf(1), true)
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(world.failures).toEqual([])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(last()).toEqual(failed('claude_not_started'))

    world.service.open(linkOf(2))
    const second = await world.service.prepare(refOf(2), PATHS)
    world.foreground.set(second?.paneStableId ?? '', 'zsh')
    await vi.advanceTimersByTimeAsync(3_000)
    world.foreground.clear()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(world.failures).toHaveLength(2)
  })

  it('the window never answers', async () => {
    world.service.open(linkOf(1))
    await vi.advanceTimersByTimeAsync(MINUTE + 3_000)
    expect(last()).toEqual(failed('window_silent'))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the setting is turned off while a link waits or its repository is looked up', async () => {
    world.onPlace = () => void world.service.setAllowed(false)
    world.service.open(linkOf(1))
    expect(await world.service.prepare(refOf(1), PATHS)).toBeNull()
    expect(last()).toEqual(failed('off'))
  })

  it('the link cannot be written down', async () => {
    world.service.open(linkOf(1))
    writeFileSync(join(world.statePath, '..', 'file'), '')
    world.statePath = join(world.statePath, '..', 'file', 'x.json')
    expect(await world.service.prepare(refOf(1), PATHS)).toBeNull()
    expect([world.placed, world.failures]).toEqual([[], [{ key: 'MPW-1', reason: 'not_stored' }]])
  })

  it('Crafterm is closed meanwhile: it says so once the window is there again', async () => {
    world.service.open(linkOf(1))
    await world.service.prepare(refOf(1), PATHS)
    world.isReady = false
    world.removeAllPrompts.mockClear()
    world.restart()
    expect([world.failures, world.removeAllPrompts.mock.calls.length]).toEqual([[], 1])
    world.isReady = true
    world.service.windowReady()
    expect(world.failures).toEqual([{ key: 'MPW-1', reason: 'interrupted' }])
    world.restart()
    expect(world.failures).toHaveLength(1)
  })

  it('keeps the terminal of a start that was cut off by quitting as the session of the ticket', async () => {
    world.service.open(linkOf(1, 'MPW-105'))
    const place = await world.service.prepare(refOf(1), PATHS)
    world.restart()
    world.service.open(linkOf(2, 'MPW-105'))
    expect(world.starts.at(-1)).toEqual({ ref: refOf(2), paneStableIds: [place?.paneStableId] })
  })

  it('"off" cannot be saved: it holds, and is saved once that works', async () => {
    const path = world.statePath
    writeFileSync(join(path, '..', 'file'), '')
    world.statePath = join(path, '..', 'file', 'x.json')
    expect([world.service.setAllowed(false), world.service.status()]).toEqual([true, { isAllowed: false }])
    await vi.advanceTimersByTimeAsync(9_000)
    world.statePath = path
    expect(world.saved().isAllowed).toBe(true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect([world.saved().isAllowed, vi.getTimerCount(), logs.filter((line) => line.endsWith('state not saved')).length]).toEqual([false, 0, 1])
  })

  it('"off" cannot be saved until Crafterm quits: that is the last try', () => {
    const path = world.statePath
    writeFileSync(join(path, '..', 'file'), '')
    world.statePath = join(path, '..', 'file', 'x.json')
    world.service.setAllowed(false)
    world.statePath = path
    world.service.dispose()
    expect(world.saved().isAllowed).toBe(false)
  })

  it('a link comes while Crafterm quits', () => {
    world.isShuttingDown = true
    world.service.open(linkOf(1))
    expect([world.starts, logs.at(-1)]).toEqual([[], '[work-link] link dropped: quitting'])
  })
})

describe('the state file', () => {
  const load = (content: string): void => {
    mkdirSync(join(world.statePath, '..'), { recursive: true })
    writeFileSync(world.statePath, content)
    world.restart()
  }

  it.each([['{'], ['[]'], ['{}'], ['{"isAllowed":"yes","links":7}'], ['{"links":[null,{"ref":1}]}']])('%s: asks as for the first time', (content) => {
    load(content)
    world.service.open(linkOf(1))
    expect([world.asked, world.starts]).toEqual([['MPW-1'], []])
  })

  it('takes a damaged record for a used link', () => {
    load(JSON.stringify({ isAllowed: true, links: [{ ref: refOf(1), key: 'MPW-1', paneStableId: 'p' }] }))
    world.service.open(linkOf(1))
    expect(logs.at(-1)).toBe(`[work-link] ${refOf(1)} dropped: known_ref`)
  })
})
