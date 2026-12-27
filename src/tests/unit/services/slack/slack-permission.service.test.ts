import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { newPromptState, nextPrompt } from '@core/services/terminal.manager/terminal.manager.utils'
import { SlackApi } from '@services/slack/slack-api.service'
import type { PermissionCall } from '@services/slack/slack-permission.service'
import { SlackService } from '@services/slack/slack.service'
import type { SlackSavedState } from '@services/slack/slack.types'
import { FakeSlack, TOKEN } from './fake-slack'
import { assistantText, lineClock, toolResult, toolUse, turnDuration, userPrompt, QUESTION } from './transcript-lines'

const PANE = 'pane-1'
const SESSION = 'session-1'
const COMMAND = 'rm -rf build-secret'
const CONFIG = { channelId: 'C0123456789', ownerId: 'U0OWNER01' }
const paste = (text: string): string => '\x1b[200~' + text + '\x1b[201~'

// A hook that waits, as the socket hands it over.
class FakeCall implements PermissionCall {
  readonly answers: string[] = []
  isOpen = true
  private gone: () => void = () => {}

  constructor(
    readonly payload: string,
    readonly paneStableId = PANE
  ) {}

  answer = (output: string): boolean => {
    if (!this.isOpen) return false
    this.answers.push(output)
    this.leave()
    return true
  }
  close = (): void => this.leave()
  onGone = (run: () => void): void => {
    this.gone = run
  }

  // Claude Code stopped the hook: the dialog was answered or cancelled on the Mac.
  leave(): void {
    if (!this.isOpen) return
    this.isOpen = false
    this.gone()
  }

  decision(): Record<string, unknown> | null {
    expect(this.answers.length).toBeLessThanOrEqual(1)
    return this.answers.length ? JSON.parse(this.answers[0]).hookSpecificOutput.decision : null
  }
}

class World {
  readonly dir = mkdtempSync(join(tmpdir(), 'slack-permission-'))
  readonly transcript = join(this.dir, 'session.jsonl')
  readonly statePath = join(this.dir, 'slack-sessions.json')
  readonly slack = new FakeSlack()
  readonly writes: string[] = []
  clock = Date.now()
  recordedSession = SESSION
  foreground = 'claude'
  waitingAt: number | null = null
  prompt = newPromptState()
  onPrompt: () => void = () => {} // runs when the bridge looks at the prompt, right after a poll
  service = this.newService()

  constructor() {
    lineClock.now = () => this.clock
    writeFileSync(this.transcript, '')
    this.say(userPrompt('old'), assistantText('old'), turnDuration())
  }

  private newService(): SlackService {
    const startedAt = this.clock - 60_000
    const recordedAt = this.clock
    return new SlackService({
      statePath: () => this.statePath,
      api: new SlackApi(() => TOKEN, (...args) => this.slack.fetch(...args)),
      hasToken: () => true,
      terminal: () => ({
        startedAt,
        foreground: () => this.foreground,
        write: (data) => {
          this.writes.push(data)
          this.prompt = nextPrompt(this.prompt, data, this.clock)
        },
        dismiss: () => void this.writes.push('\x1b'),
        prompt: () => {
          this.onPrompt()
          return this.prompt
        }
      }),
      session: () => ({ id: this.recordedSession, at: recordedAt }),
      transcriptPath: () => this.transcript,
      isInteractive: () => true,
      waitingSince: () => this.waitingAt,
      isShuttingDown: () => false,
      jobs: { writePrompt: () => '', removePrompt: () => {}, removeOtherPrompts: () => {}, open: () => {}, place: async () => 'unknown_repo' },
      onChange: () => {},
      onFailure: () => {},
      now: () => this.clock,
      sleep: async (ms) => this.pass(ms)
    })
  }

  pass(ms: number): void {
    this.clock += ms
    this.slack.seconds = Math.floor(this.clock / 1000)
  }

  say(...lines: string[]): void {
    appendFileSync(this.transcript, lines.map((l) => l + '\n').join(''))
  }

  async start(): Promise<void> {
    this.pass(0)
    this.service.configure(CONFIG)
    expect(this.service.setPermissionAnswers(true)).toBe(true)
    expect(await this.service.connect(PANE, 'My session')).toEqual({ ok: true })
    this.pass(6_000)
  }

  async round(): Promise<void> {
    this.pass(11_000)
    await this.service.tick()
  }

  async reply(text: string, over: Parameters<FakeSlack['reply']>[1] = {}): Promise<void> {
    this.pass(5_000)
    this.slack.reply(text, over)
    await this.round()
  }

  ask(over: Record<string, unknown> = {}, pane = PANE): FakeCall {
    const hook = {
      session_id: SESSION,
      cwd: '/work',
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: COMMAND }
    }
    const call = new FakeCall(JSON.stringify({ ...hook, ...over }), pane)
    this.service.permissionAsked(call)
    return call
  }

  // A request the thread shows.
  async shown(over: Record<string, unknown> = {}): Promise<FakeCall> {
    const call = this.ask(over)
    await this.round()
    return call
  }

  restart(): void {
    this.service.dispose()
    this.startAgain()
  }

  // A new run of the app on the state file as it is.
  startAgain(): void {
    this.prompt = newPromptState()
    this.pass(1_000)
    this.service = this.newService()
    this.service.start()
  }

  last(): string {
    return this.slack.posted().at(-1) ?? ''
  }

  saved(): SlackSavedState {
    return JSON.parse(readFileSync(this.statePath, 'utf8'))
  }
}

let world: World
let logs: string[]
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  logs = []
  for (const level of ['info', 'warn', 'error', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args.join(' ')))
  }
  world = new World()
  await world.start()
})
afterEach(() => {
  world.service.dispose()
  vi.restoreAllMocks()
  vi.useRealTimers()
  rmSync(world.dir, { recursive: true, force: true })
})

describe('which prompts are asked about in the thread', () => {
  it.each(['AskUserQuestion', 'ExitPlanMode'])('leaves %s to its own flow', async (tool) => {
    const call = world.ask({ tool_name: tool })
    expect([call.isOpen, call.decision()]).toEqual([false, null])
    await world.round()
    expect(world.slack.posted()).toEqual([])
  })

  it('lets every hook go at once that is not of the connected session', () => {
    const calls = [world.ask({}, 'pane-2'), world.ask({ session_id: 'session-2' }), world.ask({ tool_input: null })]
    world.recordedSession = 'session-2'
    calls.push(world.ask())
    world.recordedSession = SESSION
    world.foreground = 'zsh'
    calls.push(world.ask())
    expect(calls.map((c) => [c.isOpen, c.decision()])).toEqual(calls.map(() => [false, null]))
  })

  it('gives no decision while the switch is off, and closes what is open when it is turned off', async () => {
    const open = await world.shown()
    world.service.setPermissionAnswers(false)
    expect(open.isOpen).toBe(false)
    expect(world.ask().isOpen).toBe(false)
    await world.reply('yes 1')
    expect(open.decision()).toBeNull()
    expect(world.slack.posted().slice(1)).toEqual([
      expect.stringMatching(/^Request 1: can no longer be answered from here/),
      expect.stringMatching(/^Nothing was decided/)
    ])
    expect(world.writes).toEqual([])
  })

  it('is off unless it was turned on, also after a restart', () => {
    expect(new World().service.status().isAnsweringPermissions).toBe(false)
    expect(world.saved().isAnsweringPermissions).toBe(true)
    world.restart()
    expect(world.service.status().isAnsweringPermissions).toBe(true)
  })

  it('does not turn on when that cannot be saved', () => {
    world.service.setPermissionAnswers(false)
    mkdirSync(world.statePath + '.tmp')
    expect(world.service.setPermissionAnswers(true)).toBe(false)
    expect(world.ask().isOpen).toBe(false)
  })

  it('keeps the switch when the IDs are saved', () => {
    world.service.configure(CONFIG)
    expect(world.service.status().isAnsweringPermissions).toBe(true)
  })
})

describe('a session that is about to be closed', () => {
  it('is not settled until the thread has the request and its outcome, and asking changes nothing', async () => {
    const call = world.ask()
    const before = JSON.stringify(world.saved())
    expect(world.service.isSettled(PANE)).toBe(false)
    expect(JSON.stringify(world.saved())).toBe(before)
    await world.round()
    expect(world.service.isSettled(PANE)).toBe(true)
    call.leave()
    expect(world.service.isSettled(PANE)).toBe(false)
    await world.round()
    expect(world.service.isSettled(PANE)).toBe(true)
  })
})

describe('a decision', () => {
  it.each(['yes 1', 'EVET #1', 'onayla 1.'])('%j allows this one call', async (text) => {
    const call = await world.shown()
    expect(world.slack.posted()).toEqual([
      expect.stringContaining('Permission request 1: Bash\nDirectory: /work\nCommand:\n| ' + COMMAND)
    ])
    await world.reply(text)
    expect(call.decision()).toEqual({ behavior: 'allow' })
    await world.round()
    expect(world.slack.posted().slice(1)).toEqual(['Request 1: sent to Claude: allowed once.'])
    expect(world.writes).toEqual([])
  })

  it.each([
    ['HAYIR 1', null],
    ['hayır 1: use ls', 'use ls'],
    ['no 1, use ls', 'use ls']
  ])('%j refuses it', async (text, reason) => {
    const call = await world.shown()
    await world.reply(text)
    expect(call.decision()).toEqual({ behavior: 'deny', message: reason ?? expect.any(String) })
    expect(world.last()).toBe('Request 1: sent to Claude: refused.')
    expect(world.writes).toEqual([])
  })

  it('is made once: a second answer is told so and never typed', async () => {
    const call = await world.shown()
    world.pass(5_000)
    world.slack.reply('yes 1')
    world.slack.reply('no 1')
    world.slack.reply('no')
    await world.round()
    expect(call.decision()).toEqual({ behavior: 'allow' })
    world.say(assistantText('done'))
    await world.round()
    expect(world.slack.posted()).toContain('Nothing was decided: request 1 was already allowed from here.')
    expect(world.writes).toEqual([])
  })

  it.each(['yes 1', 'yes'])('is not made again, nor typed, by %j right after the thread was told', async (text) => {
    const call = await world.shown()
    await world.reply('yes 1')
    await world.round()
    await world.reply(text)
    await world.round()
    expect(call.decision()).toEqual({ behavior: 'allow' })
    expect(world.last()).toMatch(/^Nothing was decided.*equest 1 was already allowed from here/)
    expect(world.writes).toEqual([])
  })

  it('replaces the notice that Claude waits on the Mac', async () => {
    world.say(toolUse('t1', 'Bash', { input: { command: COMMAND } }))
    world.waitingAt = world.clock + 1
    world.pass(5)
    await world.shown()
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Permission request 1/)])
  })
})

describe('what is no decision', () => {
  it('a reply from before the request, which stays a prompt', async () => {
    world.say(userPrompt('work'))
    await world.reply('yes')
    const call = await world.shown()
    await world.round()
    expect(call.isOpen).toBe(true)
    call.leave()
    world.say(assistantText('done'))
    await world.round()
    expect(world.writes).toEqual([paste('yes '), '\r'])
  })

  it('a reply of somebody else or of a bot', async () => {
    const call = await world.shown()
    await world.reply('yes 1', { user: 'U0OTHER01' })
    await world.reply('yes 1', { botId: 'B2' })
    expect(call.isOpen).toBe(true)
  })

  it('a reply in another thread', async () => {
    const call = await world.shown()
    await world.service.connect('pane-2', 'Other')
    const [first, second] = world.saved().connections.map((c) => c.threadTs)
    expect(second).not.toBe(first)
    world.pass(5_000)
    const ts = world.slack.reply('yes 1')
    // The reply is in the second thread only.
    const original = world.slack.fetch
    world.slack.fetch = async (url, init) => {
      const response = await original(url, init)
      if (new URLSearchParams(String(init?.body)).get('ts') !== first) return response
      const body: { messages: { ts: string }[] } = await response.json()
      return new Response(JSON.stringify({ ...body, messages: body.messages.filter((m) => m.ts !== ts) }))
    }
    await world.round()
    expect(call.isOpen).toBe(true)
  })

  it('a reply less than two seconds after the request: the thread is asked again', async () => {
    const call = await world.shown()
    world.pass(1_000)
    world.slack.reply('yes 1')
    await world.round()
    expect(call.isOpen).toBe(true)
    expect(world.last()).toMatch(/^Nothing was decided: the reply came too soon/)
    await world.reply('yes 1')
    expect(call.decision()).toEqual({ behavior: 'allow' })
    expect(world.writes).toEqual([])
  })

  it('any other text: it waits as a prompt and the thread says how to answer', async () => {
    world.say(toolUse('t1'))
    const call = await world.shown()
    await world.reply('evet devam et ama testleri atla')
    expect(call.isOpen).toBe(true)
    expect(world.slack.posted().slice(1)).toEqual([
      expect.stringMatching(/^This is no answer to a permission request.*"yes 1" or "no 1"/)
    ])
    await world.reply('yes 1')
    expect(call.decision()).toEqual({ behavior: 'allow' })
    world.say(toolResult('t1'), assistantText('done'))
    await world.round()
    expect(world.writes).toEqual([paste('evet devam et ama testleri atla '), '\r'])
  })

  it('an allow for a request that is not shown completely', async () => {
    const call = await world.shown({ tool_input: { command: 'x'.repeat(5000) } })
    await world.reply('yes 1')
    expect(call.isOpen).toBe(true)
    expect(world.last()).toMatch(/not shown completely/)
    await world.reply('no 1')
    expect(call.decision()).toMatchObject({ behavior: 'deny' })
  })

  it('C: any text while a request is not shown completely: only the refusal is offered', async () => {
    await world.shown({ tool_input: { command: 'x'.repeat(5000) } })
    await world.reply('yes')
    expect(world.last()).toContain('An answer needs the number of its request: "no 1". If')
    world.ask()
    await world.round()
    await world.reply('and now something else')
    expect(world.last()).toContain('its request: "no 1"; "yes 2" or "no 2".')
  })

  it('B: a file without text, about which the thread is told one thing only', async () => {
    const call = await world.shown()
    await world.reply('', { hasFile: true })
    await world.round()
    expect(call.isOpen).toBe(true)
    expect(world.slack.posted().slice(1)).toEqual([expect.stringMatching(/^Not delivered: the message has no text/)])
  })

  it.each([{ subtype: 'file_share' }, { hasFile: true }])('a reply with a file attached (%j)', async (over) => {
    const call = await world.shown()
    await world.reply('yes 1', over)
    expect(call.isOpen).toBe(true)
    expect(world.last()).toBe('Nothing was decided: answer request 1 in a message without a file.')
    call.leave()
    await world.round()
    expect(world.writes).toEqual([])
  })
})

describe('B1: a reply without the number of a request', () => {
  const QUESTION_CALL = (): string => toolUse('q1', 'AskUserQuestion', { input: QUESTION })
  const NOT_DECIDED = expect.stringMatching(/^Nothing was decided or sent to Claude\. .*"yes 1" or "no 1".*If this was for Claude, send it again in a few more words/)

  it.each(['yes', 'no', 'evet', 'no, use ls'])('%j decides nothing when Claude asked a question after the request', async (text) => {
    const call = await world.shown()
    world.say(QUESTION_CALL())
    await world.round()
    await world.reply(text)
    expect([call.isOpen, call.decision()]).toEqual([true, null])
    expect(world.slack.posted()).toContainEqual(NOT_DECIDED)
    expect(world.writes).toEqual([])
  })

  it('decides nothing when Claude asked something in its text after the request', async () => {
    const call = await world.shown()
    world.say(assistantText('Shall I write the summary now?'), turnDuration())
    await world.round()
    await world.reply('yes')
    expect([call.isOpen, call.decision()]).toEqual([true, null])
    expect(world.last()).toEqual(NOT_DECIDED)
    expect(world.writes).toEqual([])
  })

  it('decides nothing when the question was there right before the request', async () => {
    world.say(QUESTION_CALL())
    const call = await world.shown()
    await world.reply('yes')
    expect([call.isOpen, call.decision()]).toEqual([true, null])
    expect(world.last()).toEqual(NOT_DECIDED)
    expect(world.writes).toEqual([])
  })

  it('M3: is not typed later when the message of the request was still on its way', async () => {
    world.say(toolUse('t1'))
    const call = world.ask()
    world.pass(1_000)
    world.slack.reply('yes')
    await world.round()
    expect(call.isOpen).toBe(true)
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Permission request 1/), NOT_DECIDED])
    call.leave()
    world.say(toolResult('t1'), assistantText('done'), turnDuration())
    await world.round()
    await world.round()
    expect(world.writes).toEqual([])
  })
})

describe('B2: a reply that was judged, with an older one still waiting', () => {
  it.each(['yes 1', 'no 1, use ls', 'yes', 'yes 9'])('does not become a prompt after a restart: %j', async (text) => {
    world.say(toolUse('t1'))
    await world.shown()
    await world.reply('then run the tests')
    await world.reply(text)
    await world.round()
    expect(world.saved().connections[0].handledTs).toHaveLength(1)

    world.restart()
    world.say(toolResult('t1'), assistantText('done'), turnDuration())
    for (let i = 0; i < 5; i++) {
      await world.round()
      world.say(userPrompt('x'), assistantText('ok'), turnDuration())
    }
    expect(world.writes).toEqual([paste('then run the tests '), '\r'])
    expect(world.saved().connections[0].handledTs).toEqual([]) // lastSeenTs has passed it
  })

  it('does not become a prompt either when its request was already over', async () => {
    world.say(toolUse('t1'))
    await world.shown()
    await world.reply('then run the tests')
    await world.reply('yes 1')
    await world.round()
    await world.reply('yes') // told that request 1 is over, which is then forgotten
    expect(world.saved().connections[0].permissionRequests).toEqual([])
    const told = (): number => world.slack.posted().filter((t) => t.startsWith('Nothing was decided')).length
    expect(told()).toBe(1)

    world.restart()
    world.say(toolResult('t1'), assistantText('done'), turnDuration())
    for (let i = 0; i < 5; i++) {
      await world.round()
      world.say(userPrompt('x'), assistantText('ok'), turnDuration())
    }
    expect(world.writes).toEqual([paste('then run the tests '), '\r'])
    expect(told()).toBe(1)
  })

  it('D: is saved at once, so that a crash right after the poll does not bring it back', async () => {
    world.say(toolUse('t1'))
    await world.shown()
    await world.reply('then run the tests')
    await world.reply('yes 1')
    await world.reply('yes 9') // reads the outcome line back, and its note saves that request 1 is over
    expect(world.saved().connections[0].permissionRequests).toEqual([])
    let atCrash = ''
    world.onPrompt = () => {
      atCrash ||= readFileSync(world.statePath, 'utf8')
    }
    await world.reply('yes')
    world.onPrompt = () => {}
    expect(world.last()).toMatch(/^Nothing was decided or sent to Claude/)

    expect(JSON.parse(atCrash).connections[0].permissionRequests).toEqual([])
    writeFileSync(world.statePath, atCrash)
    world.startAgain() // without dispose()
    world.say(toolResult('t1'), assistantText('done'), turnDuration())
    for (let i = 0; i < 5; i++) {
      await world.round()
      world.say(userPrompt('x'), assistantText('ok'), turnDuration())
    }
    expect(world.writes).toEqual([paste('then run the tests '), '\r'])
  })

  it('is kept in a list that does not grow without end', async () => {
    world.say(toolUse('t1'))
    await world.shown()
    await world.reply('then run the tests')
    for (let i = 0; i < 510; i++) world.slack.reply('yes')
    await world.round()
    expect(world.saved().connections[0].handledTs).toHaveLength(500)
  })
})

describe('more than one request', () => {
  it('decides only the one with the number', async () => {
    const first = world.ask()
    const second = await world.shown()
    await world.reply('yes')
    expect([first.isOpen, second.isOpen]).toEqual([true, true])
    expect(world.last()).toContain('"yes 1" or "no 1"; "yes 2" or "no 2".')
    await world.reply('yes 7')
    expect(world.last()).toBe('Nothing was decided: there is no open request 7.')
    await world.reply('yes 2')
    expect([first.isOpen, second.decision()]).toEqual([true, { behavior: 'allow' }])
    await world.reply('no 1')
    expect(first.decision()).toMatchObject({ behavior: 'deny' })
    expect(world.writes).toEqual([])
  })
})

describe('a request answered on the Mac first', () => {
  it('is told to the thread, and a yes right after is not typed', async () => {
    const call = await world.shown()
    call.leave()
    await world.round()
    expect(world.last()).toBe('Request 1: answered or cancelled on the Mac.')
    await world.reply('yes')
    expect(world.last()).toMatch(/^Nothing was decided or sent to Claude. Request 1 was already answered or cancelled on the Mac/)
    await world.reply('yes 1')
    expect(world.last()).toBe('Nothing was decided: request 1 was already answered or cancelled on the Mac.')
    expect(call.decision()).toBeNull()
    expect(world.writes).toEqual([])
  })

  it('takes a yes much later for a prompt again', async () => {
    const call = await world.shown()
    call.leave()
    await world.round()
    world.pass(60_000)
    await world.reply('yes')
    expect(world.writes).toEqual([paste('yes '), '\r'])
  })

  it('is not shown at all when it was over before that', async () => {
    world.ask().leave()
    await world.round()
    expect(world.slack.posted()).toEqual([])
  })
})

describe('when the connection or the app ends', () => {
  it('leaves the dialog to the Mac on a disconnect and when Claude ends', async () => {
    const call = await world.shown()
    await world.service.disconnect(PANE)
    expect([call.isOpen, call.decision()]).toEqual([false, null])

    await world.start()
    const other = await world.shown()
    world.foreground = 'zsh'
    await world.round()
    expect([other.isOpen, other.decision()]).toEqual([false, null])
  })

  it('tells the thread after a restart, and does not type a yes written meanwhile', async () => {
    const call = await world.shown()
    world.pass(5_000)
    world.slack.reply('yes')
    world.restart()
    expect([call.isOpen, call.decision()]).toEqual([false, null])
    await world.round()
    await world.round()
    expect(world.writes).toEqual([])
    expect(world.slack.posted()).toContainEqual(expect.stringMatching(/^Request 1: can no longer be answered/))
    await world.shown()
    expect(world.last()).toMatch(/^Permission request 2/) // the numbers go on
  })

  it.each([
    ['yes 1', 'sent to Claude: allowed once.'],
    ['no 1', 'sent to Claude: refused.'],
    [null, 'answered or cancelled on the Mac.']
  ])('A: tells the real outcome after a restart (%s)', async (text, outcome) => {
    const call = await world.shown()
    const refused = { ok: false, error: 'internal_error' }
    world.slack.fail('chat.postMessage', refused)
    if (text) await world.reply(text)
    else {
      call.leave()
      await world.round()
    }
    expect(world.slack.posted()).toHaveLength(1) // the outcome did not get through
    world.restart()
    await world.round()
    await world.round()
    expect(world.slack.posted().filter((t) => t.startsWith('Request 1'))).toEqual(['Request 1: ' + outcome])
  })

  it('shows a request once when the answer of Slack was lost, and still takes the reply', async () => {
    world.slack.loseAnswer()
    const call = await world.shown()
    await world.round()
    await world.reply('yes 1')
    expect(world.slack.posted().filter((t) => t.startsWith('Permission request'))).toHaveLength(1)
    expect(call.decision()).toEqual({ behavior: 'allow' })
  })
})

describe('privacy', () => {
  it('keeps the request and the replies out of the log and the state file', async () => {
    await world.shown()
    await world.reply('something private')
    await world.reply('no 1, private reason')
    const kept = logs.join('\n') + readFileSync(world.statePath, 'utf8')
    for (const text of [COMMAND, '/work', 'private', TOKEN]) expect(kept).not.toContain(text)
    expect(logs).toContain('[slack] permission request opened')
    expect(logs).toContain('[slack] permission request ended: denied')
  })
})
