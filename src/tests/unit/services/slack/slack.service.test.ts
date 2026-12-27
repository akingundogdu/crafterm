import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { newPromptState, nextPrompt } from '@core/services/terminal.manager/terminal.manager.utils'
import type { PaneTerminal } from '@core/services/terminal.manager/terminal.manager.types'
import { SlackApi } from '@services/slack/slack-api.service'
import { SlackService } from '@services/slack/slack.service'
import type { SlackFailure, SlackSavedState } from '@services/slack/slack.types'
import { BOT, FakeSlack, TOKEN } from './fake-slack'
import {
  QUESTION,
  assistantText,
  compaction,
  enqueued,
  interrupted,
  lineClock,
  localCommand,
  queuedPrompt,
  thinking,
  toolResult,
  shellCommand,
  toolUse,
  turnDuration,
  userPrompt
} from './transcript-lines'

// Runs when the bridge starts to look at the files of the background agents.
const onAgentCheck = vi.hoisted(() => ({ run: (): void => {} }))
const opened = vi.hoisted(() => [] as string[])
vi.mock('fs/promises', async (original) => {
  const fs = await original<typeof import('fs/promises')>()
  const readdir = (path: string, options: { recursive: true }): Promise<string[]> => {
    onAgentCheck.run()
    return fs.readdir(path, options)
  }
  const open = (path: string, flags: string): ReturnType<typeof fs.open> => {
    opened.push(path)
    return fs.open(path, flags)
  }
  return { ...fs, readdir, open }
})

const PANE = 'pane-1'
const SESSION = 'session-1'
const CONFIG = { channelId: 'C0123456789', ownerId: 'U0OWNER01' }
const paste = (text: string): string => `\x1b[200~${text}\x1b[201~`

// One pane with a Claude session, a transcript file, a clock and an in-memory Slack.
class World {
  readonly dir = mkdtempSync(join(tmpdir(), 'slack-bridge-'))
  readonly transcript = join(this.dir, `${SESSION}.jsonl`)
  readonly statePath = join(this.dir, 'slack-sessions.json')
  readonly slack = new FakeSlack()
  readonly failures: SlackFailure[] = []
  readonly writes: string[] = []
  clock = Date.now()
  startedAt = this.clock - 60_000
  foreground: string | null = 'claude'
  isPaneOpen = true
  closedPanes = new Set<string>()
  sessionId = SESSION
  sessionAt = this.clock
  waitingAt: number | null = null
  isShuttingDown = false
  prompt = newPromptState()
  // Sessions the hook may record: a terminal session, or one of `claude -p`.
  isInteractive: Record<string, boolean> = { [SESSION]: true }
  onWrite: (data: string) => void = () => {}
  onSleep: () => void = () => {}
  service = this.newService()

  constructor() {
    lineClock.now = () => this.clock
    writeFileSync(this.transcript, '')
    this.say(userPrompt('old prompt'), assistantText('old answer'), turnDuration())
  }

  private newService(): SlackService {
    return new SlackService({
      statePath: () => this.statePath,
      api: new SlackApi(() => TOKEN, this.slack.fetch),
      hasToken: () => true,
      terminal: (id) => (this.isPaneOpen && !this.closedPanes.has(id) ? this.terminal() : null),
      session: () => ({ id: this.sessionId, at: this.sessionAt }),
      transcriptPath: () => this.transcript,
      isInteractive: (id) => this.isInteractive[id] ?? null,
      waitingSince: () => this.waitingAt,
      isShuttingDown: () => this.isShuttingDown,
      jobs: { writePrompt: () => '', removePrompt: () => {}, removeOtherPrompts: () => {}, open: () => {}, place: async () => 'unknown_repo' },
      onChange: () => {},
      onFailure: (failure) => this.failures.push(failure),
      now: () => this.clock,
      sleep: async (ms) => {
        this.clock += ms
        this.onSleep()
      }
    })
  }

  private terminal(): PaneTerminal {
    return {
      startedAt: this.startedAt,
      foreground: () => this.foreground,
      write: (data) => {
        this.writes.push(data)
        this.press(data)
        this.onWrite(data)
      },
      dismiss: () => {
        this.writes.push('\x1b')
      },
      prompt: () => this.prompt
    }
  }

  // Keys the user presses in the pane, one by one.
  press(...keys: string[]): void {
    for (const key of keys) this.prompt = nextPrompt(this.prompt, key, this.clock)
  }

  say(...lines: string[]): void {
    appendFileSync(this.transcript, lines.map((l) => l + '\n').join(''))
  }

  agentSays(...lines: string[]): string {
    const dir = join(this.dir, SESSION, 'subagents')
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'agent-1.jsonl')
    appendFileSync(path, lines.map((l) => l + '\n').join(''))
    return path
  }

  saved(): SlackSavedState {
    return JSON.parse(readFileSync(this.statePath, 'utf8'))
  }

  async connect(): Promise<void> {
    this.service.configure(CONFIG)
    expect(await this.service.connect(PANE, 'My session')).toEqual({ ok: true })
    this.clock += 6_000 // past the start-up settle time
  }

  async rounds(count = 1, gapMs = 11_000): Promise<void> {
    for (let i = 0; i < count; i++) {
      this.clock += gapMs
      await this.service.tick()
    }
  }

  // The SessionStart hook records another session for the pane.
  switchSession(id: string, isInteractive: boolean): void {
    this.sessionId = id
    this.sessionAt = this.clock
    this.isInteractive[id] = isInteractive
  }

  // The app is closed and opened again; the pane is restored later.
  restart(whileClosed: () => void = () => {}): void {
    this.service.dispose()
    whileClosed()
    this.writes.length = 0
    this.prompt = newPromptState()
    this.service = this.newService()
    this.service.start()
  }

  // A directory in the temp file's place makes every save fail.
  blockState(): void {
    mkdirSync(`${this.statePath}.tmp`)
  }

  unblockState(): void {
    rmSync(`${this.statePath}.tmp`, { recursive: true })
  }

  isConnected(): boolean {
    return this.service.status().connectedPaneIds.includes(PANE)
  }
}

let world: World
let logs: string[]
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  logs = []
  for (const level of ['info', 'warn', 'error', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args.join(' ')))
  }
  world = new World()
})
afterEach(() => {
  world.service.dispose()
  onAgentCheck.run = () => {}
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('connecting', () => {
  it('opens a thread and posts nothing from before', async () => {
    await world.connect()
    await world.rounds(2)
    expect(world.slack.count('chat.postMessage')).toBe(1)
    expect(world.slack.calls.find((c) => c.method === 'chat.postMessage')?.params.thread_ts).toBeUndefined()
  })

  it('needs settings, a running Claude, its session and its transcript', async () => {
    expect(await world.service.connect(PANE, 'x')).toEqual({ ok: false, reason: 'not_configured' })
    world.service.configure(CONFIG)
    world.foreground = 'zsh'
    expect(await world.service.connect(PANE, 'x')).toEqual({ ok: false, reason: 'no_claude' })
    world.foreground = 'claude'
    world.sessionAt = world.startedAt - 1 // recorded in an earlier run of the app
    expect(await world.service.connect(PANE, 'x')).toEqual({ ok: false, reason: 'no_session' })
    expect(world.slack.calls).toEqual([])
  })

  it('connects a pane once when asked twice', async () => {
    world.service.configure(CONFIG)
    await Promise.all([world.service.connect(PANE, 'x'), world.service.connect(PANE, 'x')])
    expect(world.slack.count('chat.postMessage')).toBe(1)
  })

  it('returns the reason when Slack refuses, and stays disconnected', async () => {
    world.service.configure(CONFIG)
    world.slack.fail('chat.postMessage', { ok: false, error: 'not_in_channel' })
    expect(await world.service.connect(PANE, 'x')).toEqual({ ok: false, reason: 'not_in_channel' })
    expect(world.isConnected()).toBe(false)
  })

  it('rejects malformed IDs', () => {
    expect(world.service.configure({ ...CONFIG, channelId: '#general' })).toEqual({ ok: false, error: 'invalid_channel' })
    expect(world.service.configure({ ...CONFIG, ownerId: 'me' })).toEqual({ ok: false, error: 'invalid_owner' })
  })

  it('tests the connection without posting', async () => {
    expect(await world.service.test()).toEqual({ ok: false, reason: 'not_configured' })
    world.service.configure(CONFIG)
    expect(await world.service.test()).toEqual({ ok: true })
    world.slack.fail('auth.test', { ok: false, error: 'invalid_auth' })
    expect(await world.service.test()).toEqual({ ok: false, reason: 'invalid_auth' })
    expect(world.slack.count('chat.postMessage')).toBe(0)
  })
})

describe('what is posted', () => {
  it('posts finished text only, escaped, in order and once', async () => {
    await world.connect()
    world.say(
      userPrompt('typed on the Mac'),
      thinking('private thought', 'm1', 'tool_use'),
      toolUse('t1', 'Bash', { message: 'm1', input: { command: 'cat secret' } }),
      toolResult('t1', 'tool output'),
      assistantText('First <!channel> & co'),
      userPrompt('more'),
      assistantText('Second')
    )
    await world.rounds(3)
    expect(world.slack.posted()).toEqual(['First &lt;!channel&gt; &amp; co', 'Second'])
  })

  it('waits for a line that is still being written', async () => {
    await world.connect()
    const line = assistantText('Whole')
    appendFileSync(world.transcript, line.slice(0, 40))
    await world.rounds()
    expect(world.slack.posted()).toEqual([])
    appendFileSync(world.transcript, line.slice(40) + '\n')
    await world.rounds()
    expect(world.slack.posted()).toEqual(['Whole'])
  })

  it('posts a question once, with its lead and numbered options', async () => {
    await world.connect()
    world.say(
      assistantText('Two ways.', { id: 'm', stop: 'tool_use' }),
      toolUse('q1', 'AskUserQuestion', { message: 'm', input: QUESTION })
    )
    await world.rounds(3)
    expect(world.slack.posted()).toHaveLength(1)
    expect(world.slack.posted()[0]).toMatch(/^Two ways\.[^]*Which way\?\n1\. Left - the short one\n2\. Right/)
  })

  it('says once that a permission is waited for, without the tool call', async () => {
    await world.connect()
    world.say(toolUse('t1', 'Bash', { input: { command: 'rm secret' } }))
    world.waitingAt = 1 // left over from an earlier turn
    await world.rounds()
    expect(world.slack.posted()).toEqual([])
    world.waitingAt = world.clock + 1_000
    await world.rounds(3)
    expect(world.slack.posted()).toEqual(['Claude is waiting for a permission on the Mac.'])
  })
})

describe('replies from Slack', () => {
  it('types the owner reply as a bracketed paste and then Enter', async () => {
    await world.connect()
    world.slack.reply('run the &lt;tests&gt;\nplease')
    await world.rounds(3)
    expect(world.writes).toEqual([paste('run the <tests>\nplease '), '\r'])
  })

  it('ignores everybody else and messages for the bot', async () => {
    await world.connect()
    world.slack.reply('hi', { user: 'U0OTHER01' })
    world.slack.reply('hi', { botId: 'B2' })
    world.slack.reply('hi', { subtype: 'channel_join' })
    world.slack.reply(`<@${BOT}> hi`)
    await world.rounds(2)
    expect(world.writes).toEqual([])
    expect(world.slack.posted()).toEqual([])
  })

  it('does not run commands or terminal sequences', async () => {
    await world.connect()
    world.slack.reply('/clear\x1b[201~\r!ls')
    await world.rounds()
    expect(world.writes).toEqual([paste('From Slack: /clear[201~\n!ls '), '\r'])
  })

  it('delivers one reply per turn', async () => {
    await world.connect()
    world.slack.reply('one')
    world.slack.reply('two')
    await world.rounds()
    expect(world.writes).toEqual([paste('one '), '\r'])
    world.say(userPrompt('one'))
    await world.rounds(3)
    expect(world.writes).toHaveLength(2)
    world.say(assistantText('did one'))
    await world.rounds()
    expect(world.writes.slice(2)).toEqual([paste('two '), '\r'])
  })

  it('queues a reply while Claude works, says so once, and delivers it afterwards', async () => {
    await world.connect()
    world.say(userPrompt('long job'))
    world.slack.reply('next')
    await world.rounds(3)
    expect(world.writes).toEqual([])
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Queued: Claude is still working/)])
    world.say(assistantText('Finished'))
    await world.rounds()
    expect(world.writes).toEqual([paste('next '), '\r'])
  })

  it('never answers a permission prompt', async () => {
    await world.connect()
    world.say(toolUse('t1'))
    world.waitingAt = world.clock + 1_000
    world.slack.reply('yes')
    world.slack.reply('1')
    await world.rounds(5)
    expect(world.writes).toEqual([])
  })

  it('never answers the permission prompt of a background agent', async () => {
    await world.connect()
    const agent = world.agentSays(toolUse('t1', 'Bash', { extra: { isSidechain: true } }))
    world.slack.reply('yes')
    await world.rounds(2)
    expect(world.writes).toEqual([])

    const before = new Date(world.startedAt - 1_000)
    utimesSync(agent, before, before) // an agent of an earlier run cannot ask any more
    await world.rounds()
    expect(world.writes).toEqual([paste('yes '), '\r'])
  })

  it('holds the Enter back when such a prompt opens right after the paste', async () => {
    await world.connect()
    world.onSleep = () => {
      world.onSleep = () => {}
      world.agentSays(toolUse('t1', 'Bash', { extra: { isSidechain: true } }))
    }
    world.slack.reply('yes')
    await world.rounds(2)
    expect(world.writes).toEqual([paste('yes ')])
    world.agentSays(toolResult('t1', 'x', { isSidechain: true }))
    await world.rounds()
    expect(world.writes).toEqual([paste('yes '), '\r'])
  })

  it('waits while the prompt on the Mac holds unsent text', async () => {
    await world.connect()
    world.press('!rm ')
    world.slack.reply('hello')
    await world.rounds(2)
    expect(world.writes).toEqual([])
    world.press('\x03')
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })

  it.each(['\x1b[C', '\x1bOC'])('H2: waits after the key %j, which accepts a suggested prompt', async (key) => {
    await world.connect()
    world.press(key)
    world.slack.reply('hello')
    await world.rounds(2)
    expect(world.writes).toEqual([])
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Queued: the prompt on the Mac may hold unsent text/)])
  })

  it('H2: does not take a Ctrl-C that interrupted a turn for a cleared prompt', async () => {
    await world.connect()
    world.say(userPrompt('work'))
    world.press('!rm ', '\x03')
    world.clock += 1_000
    world.say(interrupted())
    world.slack.reply('hello')
    await world.rounds(3)
    expect(world.writes).toEqual([])
    world.press('\x03') // idle now, so this one clears it
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })
})

describe('answering a question', () => {
  beforeEach(async () => {
    await world.connect()
    world.say(toolUse('q1', 'AskUserQuestion', { input: QUESTION }))
    await world.rounds()
    world.slack.reply('left, but slowly')
  })

  it('dismisses the question, waits for the transcript, then sends the reply', async () => {
    let checks = 0
    world.onSleep = () => {
      if (world.writes.length === 1 && ++checks === 3) world.say(toolResult('q1'), interrupted())
    }
    await world.rounds()
    expect(world.writes).toEqual(['\x1b', paste('left, but slowly '), '\r'])
    expect(checks).toBe(3)
  })

  it('sends Escape once and no text while the question stays open', async () => {
    await world.rounds(4)
    expect(world.writes).toEqual(['\x1b'])
    expect(world.slack.posted().at(-1)).toMatch(/^Queued: the open question/)
  })

  it('does not send Escape when another tool call is pending beside it', async () => {
    world.say(toolUse('t1', 'Bash'))
    await world.rounds(2)
    expect(world.writes).toEqual([])
  })
})

describe('a pane without Claude', () => {
  it('never writes to a shell: disconnects and says so', async () => {
    await world.connect()
    await world.rounds()
    world.foreground = 'zsh'
    world.slack.reply('rm -rf ~')
    await world.rounds(2)
    expect(world.writes).toEqual([])
    expect(world.isConnected()).toBe(false)
    expect(world.slack.posted()).toEqual([expect.stringMatching(/session ended/)])
  })

  it.each([
    ['the pane was closed', () => (world.isPaneOpen = false)],
    ['the foreground is unknown', () => (world.foreground = null)],
    ['the pane runs another session', () => world.switchSession('session-2', true)]
  ])('disconnects when %s', async (_name, change) => {
    await world.connect()
    change()
    world.slack.reply('hello')
    await world.rounds()
    expect(world.writes).toEqual([])
    expect(world.isConnected()).toBe(false)
  })

  it('sends no Enter when Claude exits right after the paste', async () => {
    await world.connect()
    world.onWrite = () => (world.foreground = 'zsh')
    world.slack.reply('rm -rf ~')
    await world.rounds(2)
    expect(world.writes).toEqual([paste('rm -rf ~ ')])
    expect(world.isConnected()).toBe(false)
  })
})

describe('across a restart', () => {
  it('goes on with the same session, exactly once', async () => {
    await world.connect()
    world.say(assistantText('before'))
    world.slack.reply('first')
    await world.rounds(2)
    world.foreground = 'zsh'
    world.restart()
    await world.rounds(2) // the restored shell has not started Claude yet
    expect(world.isConnected()).toBe(true)

    world.say(userPrompt('first'), assistantText('after'))
    world.foreground = 'claude'
    await world.rounds(3)
    expect(world.slack.posted().filter((t) => t === 'before' || t === 'after')).toEqual(['before', 'after'])
    expect(world.writes).toEqual([])
  })

  it('drops the connection when another session was restored', async () => {
    await world.connect()
    world.restart()
    world.switchSession('session-2', true)
    await world.rounds()
    expect(world.isConnected()).toBe(false)
  })

  it('does not type into a pane whose session record is from the last run', async () => {
    await world.connect()
    world.restart()
    world.startedAt = world.sessionAt + 1
    world.slack.reply('hello')
    await world.rounds(3)
    expect(world.writes).toEqual([])
    expect(world.isConnected()).toBe(true)
  })

  it('does not repeat a post whose answer was lost, even after a restart', async () => {
    await world.connect()
    world.say(assistantText('once'))
    world.slack.loseAnswer()
    await world.rounds()
    expect(world.saved().connections[0].inflightKey).toMatch(/\/0$/)
    world.restart()
    await world.rounds(2)
    expect(world.slack.posted().filter((t) => t === 'once')).toHaveLength(1)
  })

  it('goes on with the next part of a long text', async () => {
    await world.connect()
    world.say(assistantText('a'.repeat(3800) + ' ' + 'b'.repeat(3800)))
    world.slack.next.set('chat.postMessage', [])
    const original = world.slack.fetch
    let posts = 0
    world.slack.fetch = async (url, init) => {
      if (String(url).endsWith('chat.postMessage') && ++posts === 2) throw new Error('offline')
      return original(url, init)
    }
    world.restart()
    await world.rounds()
    await world.rounds(2)
    const parts = world.slack.posted().filter((t) => /^(a+|b+)$/.test(t)).map((t) => t[0])
    expect(parts).toEqual(['a', 'b'])
  })
})

describe('ending', () => {
  it('posts one closing line on disconnect and stops', async () => {
    await world.connect()
    await world.service.disconnect(PANE)
    await world.service.disconnect(PANE)
    world.say(assistantText('later'))
    world.slack.reply('hello')
    await world.rounds(2)
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Disconnected/)])
    expect(world.saved().connections).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('posts one line on quit, however often dispose runs, and keeps the connection', async () => {
    await world.connect()
    world.service.dispose()
    world.service.dispose()
    await vi.waitFor(() => expect(world.slack.posted()).toHaveLength(1))
    expect(world.saved().connections).toHaveLength(1)
  })

  it('does not take the shutdown for a closed pane', async () => {
    await world.connect()
    world.isShuttingDown = true
    world.isPaneOpen = false
    await world.rounds(2)
    expect(world.isConnected()).toBe(true)
  })
})

describe('failures', () => {
  it('reports a refusal once, backs off, and reports again only after it worked', async () => {
    await world.connect()
    const refused = { ok: false, error: 'not_in_channel' }
    world.slack.fail('conversations.replies', refused, refused, refused)
    const before = world.slack.count('conversations.replies')
    await world.rounds(4, 3_000) // retries after 5 s and 10 s, not every 3 s
    expect(world.slack.count('conversations.replies') - before).toBe(2)
    expect(world.failures).toEqual([{ paneStableId: PANE, reason: 'not_in_channel' }])

    await world.rounds(3, 60_000)
    world.slack.fail('conversations.replies', refused)
    await world.rounds()
    expect(world.failures).toHaveLength(2)
  })

  it('waits as long as a rate limit asks and stays quiet about a short one', async () => {
    await world.connect()
    world.slack.fail('conversations.replies', new Response('', { status: 429, headers: { 'retry-after': '60' } }))
    await world.rounds()
    const calls = world.slack.calls.length
    await world.rounds(5, 10_000)
    expect(world.slack.calls).toHaveLength(calls)
    await world.rounds()
    expect(world.slack.calls.length).toBeGreaterThan(calls)
    expect(world.failures).toEqual([])
  })

  it('reports a lasting network failure once', async () => {
    await world.connect()
    world.slack.fail('conversations.replies', ...Array.from({ length: 6 }, () => new Error('offline')))
    await world.rounds(6, 6 * 60_000)
    expect(world.failures).toEqual([{ paneStableId: PANE, reason: 'network' }])
  })

  it('disconnects when the thread was deleted', async () => {
    await world.connect()
    world.slack.thread.length = 0
    await world.rounds()
    expect(world.failures).toEqual([{ paneStableId: PANE, reason: 'thread_not_found' }])
    expect(world.isConnected()).toBe(false)
  })

  it('makes no request while nothing is connected', async () => {
    world.service.configure(CONFIG)
    world.service.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(world.slack.calls).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('privacy', () => {
  it('keeps the token and message text out of the state file, the status and the log', async () => {
    await world.connect()
    world.say(assistantText('confidential answer'))
    world.slack.reply('confidential reply')
    await world.rounds(2)
    world.slack.fail('conversations.replies', new Error(`Bearer ${TOKEN}`))
    await world.rounds()
    const seen = [readFileSync(world.statePath, 'utf8'), JSON.stringify(world.service.status()), ...logs].join('\n')
    expect(logs.length).toBeGreaterThan(0)
    expect(seen).not.toContain(TOKEN)
    expect(seen).not.toContain('confidential')
  })
})

describe('H1: keys pressed while a reply is on its way', () => {
  it('does not paste behind text typed while the question closes', async () => {
    await world.connect()
    world.say(toolUse('q1', 'AskUserQuestion', { input: QUESTION }))
    await world.rounds()
    world.slack.reply('left')
    world.onSleep = () => {
      if (world.writes.length !== 1 || world.prompt.text) return
      world.press('!', 'e', 'c', 'h', 'o', ' ')
      world.say(toolResult('q1'), interrupted())
    }
    await world.rounds(2)
    expect(world.writes).toEqual(['\x1b'])
    expect(world.slack.posted().at(-1)).toMatch(/^Queued: the prompt on the Mac may hold unsent text/)
  })

  it('does not paste behind text typed while the agent files are read', async () => {
    await world.connect()
    onAgentCheck.run = () => {
      onAgentCheck.run = () => {}
      world.press('!')
    }
    world.slack.reply('ls')
    await world.rounds(2)
    expect(world.writes).toEqual([])
  })

  it('does not submit once the pasted text was changed on the Mac', async () => {
    await world.connect()
    world.onSleep = () => {
      if (world.writes.length === 1) world.press('\x7f')
      world.onSleep = () => {}
    }
    world.slack.reply('hello')
    await world.rounds(3)
    expect(world.writes).toEqual([paste('hello ')])
    expect(world.slack.posted()).toEqual([
      'Not sent: the prompt was changed on the Mac. The text may still be there.' // N2
    ])
  })

  it('N2: does not call a reply unsent that was submitted on the Mac', async () => {
    await world.connect()
    world.onSleep = () => {
      if (world.writes.length === 1) world.press('\r')
      world.onSleep = () => {}
    }
    world.slack.reply('hello')
    await world.rounds()
    world.say(userPrompt('hello')) // the transcript shows it a little later
    await world.rounds(3)
    expect(world.writes).toEqual([paste('hello ')])
    expect(world.slack.posted()).toEqual([])
  })

  it('R2: does not take an Enter that answered a dialog for a sent reply', async () => {
    await world.connect()
    world.onSleep = () => {
      if (world.writes.length === 1) world.press('\r')
      world.onSleep = () => {}
    }
    world.slack.reply('hello')
    await world.rounds(3)
    expect(world.writes).toEqual([paste('hello ')])
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Not sent: the prompt was changed on the Mac/)])
  })

  it('does not send Escape to a question that is being answered on the Mac', async () => {
    await world.connect()
    world.say(toolUse('q1', 'AskUserQuestion', { input: QUESTION }))
    await world.rounds()
    world.press(...'my own answer')
    world.slack.reply('left')
    await world.rounds(2)
    expect(world.writes).toEqual([])
  })

  it('does not send Escape into a turn that has gone on', async () => {
    await world.connect()
    world.say(toolUse('q1', 'AskUserQuestion', { input: QUESTION }))
    await world.rounds()
    world.slack.reply('left')
    onAgentCheck.run = () => {
      onAgentCheck.run = () => {}
      world.say(toolResult('q1')) // answered on the Mac at this very moment
    }
    await world.rounds(2)
    expect(world.writes).toEqual([])
  })
})

describe('R1: Enter with a draft in the prompt', () => {
  it('may have answered a dialog, so a prompt in the transcript has to show that the draft is gone', async () => {
    await world.connect()
    world.say(userPrompt('work'))
    world.clock += 1_000
    world.press('!rm -r build')
    world.say(toolUse('t1'))
    world.press('\r') // approves the permission
    world.clock += 1_000
    world.say(toolResult('t1'), assistantText('Done.'), turnDuration())
    world.slack.reply('hello')
    await world.rounds(3)
    expect(world.writes).toEqual([])
    world.say(userPrompt('on the Mac'), assistantText('Done.'), turnDuration())
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })

  it.each([
    ['a prompt', 'go', () => [userPrompt('go')]],
    ['a "!" command', '!ls', shellCommand]
  ])('holds nothing back after %s sent as usual', async (_name, text, lines) => {
    await world.connect()
    world.press(text, '\r')
    world.clock += 100
    world.say(...lines(), assistantText('Done.'), turnDuration())
    world.slack.reply('hello')
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })
})

describe('R3: Ctrl-C while stop hooks run', () => {
  it('is not taken for a cleared prompt', async () => {
    await world.connect()
    world.say(userPrompt('work'), assistantText('Done.'))
    world.press('!rm ')
    world.clock += 10_000
    world.press('\x03')
    await world.rounds(1, 1_000) // a look at the session before the line that ends the turn
    world.say(turnDuration())
    world.slack.reply('hello')
    await world.rounds(3)
    expect(world.writes).toEqual([])
    world.press('\x03')
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })
})

describe('H3: a menu of Claude Code', () => {
  it.each([
    ['a command', ['/model', '\r']],
    ['an unknown prompt', ['\x1b[A', '\r']],
    ['Escape twice', ['\x1b', '\x1b']],
    ['the external editor', ['\x07']]
  ])('holds replies after %s and says why, until the prompt was used again', async (_name, keys) => {
    await world.connect()
    world.press(...keys)
    world.slack.reply('hello')
    await world.rounds(4)
    expect(world.writes).toEqual([])
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Queued: a menu or an editor may be open/)])

    world.press('\r')
    world.clock += 1_000
    world.say(userPrompt('on the Mac'), assistantText('Done.'))
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })

  it('goes on once the command that opened it has finished', async () => {
    await world.connect()
    world.press('/model', '\r')
    world.clock += 1_000
    world.say(...localCommand())
    world.slack.reply('hello')
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })

  it('does not take a turn that ends behind the menu for the prompt', async () => {
    await world.connect()
    world.say(userPrompt('work'))
    world.clock += 1_000
    world.press('/model', '\r')
    world.clock += 1_000
    world.say(assistantText('Done.'))
    world.slack.reply('hello')
    await world.rounds(2)
    expect(world.writes).toEqual([])
  })

  it('ignores keys that went to the shell before Claude started', async () => {
    world.press('\x1b[A', '\r')
    world.clock += 1_000
    world.sessionAt = world.clock
    await world.connect()
    world.slack.reply('hello')
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })

  it('tells the thread when another reason to wait lasts', async () => {
    await world.connect()
    world.say(userPrompt('work'))
    world.slack.reply('hello')
    await world.rounds()
    world.press('/model', '\r')
    world.say(assistantText('Done.'))
    await world.rounds(8)
    const notices = world.slack.posted().filter((t) => t.startsWith('Queued'))
    expect(notices).toEqual([expect.stringMatching(/still working/), expect.stringMatching(/menu/)])
  })

  it('tells the thread about a reply that is pasted but cannot be submitted', async () => {
    await world.connect()
    world.onSleep = () => {
      if (world.writes.length === 1) world.say(userPrompt('from elsewhere'))
      world.onSleep = () => {}
    }
    world.slack.reply('hello')
    await world.rounds(2)
    expect(world.writes).toEqual([paste('hello ')])
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Queued: Claude is still working/)])
  })
})

describe('H4: lines without a turn', () => {
  it('delivers a reply after /compact without anybody at the Mac', async () => {
    await world.connect()
    world.press('/compact', '\r')
    world.clock += 1_000
    world.say(...compaction('manual'), ...localCommand())
    world.slack.reply('hello')
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })
})

describe('M2: saved connections that never come back', () => {
  it('ends one whose pane is closed before Claude was back', async () => {
    await world.connect()
    world.restart()
    world.foreground = 'zsh'
    await world.rounds()
    expect(world.isConnected()).toBe(true)
    world.isPaneOpen = false
    await world.rounds()
    expect(world.isConnected()).toBe(false)
  })

  it('keeps one whose pane is not restored yet, but not for more than a week', async () => {
    await world.connect()
    world.isPaneOpen = false
    world.restart()
    world.clock += 6 * 24 * 60 * 60_000
    await world.rounds()
    expect(world.isConnected()).toBe(true)
    world.clock += 2 * 24 * 60 * 60_000
    await world.rounds()
    expect(world.isConnected()).toBe(false)
    expect(world.slack.posted().at(-1)).toMatch(/not open for a week/)
  })

  it('does not slow the others down', async () => {
    await world.connect()
    const saved = world.saved()
    const asleep = Array.from({ length: 10 }, (_, i) => ({ ...saved.connections[0], paneStableId: `gone-${i}` }))
    world.closedPanes = new Set(asleep.map((c) => c.paneStableId))
    // After dispose, which writes the file too.
    world.restart(() => {
      writeFileSync(world.statePath, JSON.stringify({ ...saved, connections: [...saved.connections, ...asleep] }))
    })
    expect(world.service.status().connectedPaneIds).toHaveLength(11)
    const before = world.slack.count('conversations.replies')
    await world.rounds(4, 3_000)
    expect(world.slack.count('conversations.replies') - before).toBe(4)
  })
})

describe('M3: status', () => {
  it('names the connections whose session is not open', async () => {
    await world.connect()
    expect(world.service.status().pausedPaneIds).toEqual([])
    world.restart()
    expect(world.service.status()).toMatchObject({ connectedPaneIds: [PANE], pausedPaneIds: [PANE] })
    await world.rounds()
    expect(world.service.status().pausedPaneIds).toEqual([])
  })
})

describe('M4: a claude -p run by a tool call', () => {
  it('neither ends the connection nor stops delivery once the session goes on', async () => {
    await world.connect()
    world.say(toolUse('t1'))
    world.clock += 1_000
    world.switchSession('nested', false)
    world.slack.reply('hello')
    await world.rounds(2)
    expect(world.isConnected()).toBe(true)
    expect(world.writes).toEqual([])
    world.say(toolResult('t1'), assistantText('Done.'))
    await world.rounds()
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })

  it('does not type while the recorded session is not known yet', async () => {
    await world.connect()
    world.sessionId = 'unknown'
    world.sessionAt = world.clock
    world.slack.reply('hello')
    await world.rounds(2)
    expect(world.writes).toEqual([])
    expect(world.isConnected()).toBe(true)
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Queued: .*another Claude session.*Send a prompt on the Mac to go on\.$/)])
  })

  it('is not connected in place of the real session', async () => {
    world.service.configure(CONFIG)
    world.switchSession('nested', false)
    expect(await world.service.connect(PANE, 'x')).toEqual({ ok: false, reason: 'nested_session' })
    expect(world.slack.count('chat.postMessage')).toBe(0)
  })
})

describe('M5: messages with a file or sent to the channel too', () => {
  it('delivers their text and says when there is none', async () => {
    await world.connect()
    world.slack.reply('look at this', { subtype: 'file_share' })
    world.slack.reply('', { subtype: 'file_share' })
    await world.rounds(3)
    expect(world.writes).toEqual([paste('look at this '), '\r'])
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Not delivered: the message has no text/)])
  })
})

describe('an unwritable state file', () => {
  it('L1: keeps the old settings, and a disconnect is saved later', async () => {
    await world.connect()
    world.blockState()
    expect(world.service.configure({ ...CONFIG, channelId: 'C9999999999' })).toEqual({ ok: false, error: 'not_stored' })
    expect(world.service.status().channelId).toBe(CONFIG.channelId)
    await world.service.disconnect(PANE)
    expect(world.isConnected()).toBe(false)
    world.unblockState()
    expect(world.saved().connections).toHaveLength(1)
    await world.rounds()
    expect(world.saved().connections).toEqual([])
  })

  it('L1: types nothing it could repeat after a restart, and reports it once', async () => {
    await world.connect()
    world.blockState()
    world.slack.reply('hello')
    await world.rounds(3)
    expect(world.writes).toEqual([])
    expect(world.failures).toEqual([{ paneStableId: PANE, reason: 'storage' }])
    world.unblockState()
    await world.rounds(1, 6 * 60_000)
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })

  it('L2: says in the new thread that connecting failed', async () => {
    world.service.configure(CONFIG)
    world.blockState()
    expect(await world.service.connect(PANE, 'x')).toEqual({ ok: false, reason: 'storage' })
    expect(world.isConnected()).toBe(false)
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Connecting failed/)])
  })
})

describe('N1: a background agent with an open tool call', () => {
  it('holds replies however long it takes and whatever is sent on the Mac, until the app was restarted', async () => {
    await world.connect()
    const agent = world.agentSays(toolUse('t1', 'Bash', { extra: { isSidechain: true } }))
    const written = new Date(world.clock)
    utimesSync(agent, written, written)
    world.say(enqueued('x'))
    world.clock += 1_000
    world.say(queuedPrompt('human')) // stamped now, but typed before
    world.clock += 11 * 60_000
    world.slack.reply('hello')
    await world.rounds(2)
    expect(world.writes).toEqual([])
    expect(world.slack.posted()).toEqual([expect.stringMatching(/^Queued: a background agent.*restart Crafterm\.$/)])
    world.say(userPrompt('on the Mac'), assistantText('Done.'))
    await world.rounds(2)
    expect(world.writes).toEqual([])

    world.restart()
    world.startedAt = world.clock
    world.sessionAt = world.clock
    await world.rounds(2)
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })
})

describe('N3: a notice about a waiting reply', () => {
  it('is not repeated after a restart', async () => {
    await world.connect()
    world.agentSays(toolUse('t1', 'Bash', { extra: { isSidechain: true } }))
    world.slack.reply('hello')
    await world.rounds()
    world.say(userPrompt('on the Mac'), assistantText('Done.'))
    await world.rounds() // the notice is no longer the last post
    world.restart()
    await world.rounds(8)
    expect(world.slack.posted().filter((t) => t.startsWith('Queued'))).toHaveLength(1)
  })
})

describe('N6: removing the token while a connection is being made', () => {
  it('waits for it, ends it, and starts no other one meanwhile', async () => {
    const original = world.slack.fetch
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    let isBlocked = true
    world.slack.fetch = async (url, init) => {
      if (isBlocked && String(url).endsWith('chat.postMessage')) {
        isBlocked = false
        await gate
      }
      return original(url, init)
    }
    world.restart()
    world.service.configure(CONFIG)
    const connecting = world.service.connect(PANE, 'x')
    const removing = world.service.withoutConnections(() => world.slack.posted())
    const other = await world.service.connect('pane-2', 'y')
    release()
    expect(await connecting).toEqual({ ok: true })
    expect(await removing).toEqual([expect.stringMatching(/^Disconnected/)])
    expect(other).toEqual({ ok: false, reason: 'not_configured' })
    expect(world.service.status().connectedPaneIds).toEqual([])
    expect(await world.service.connect(PANE, 'x')).toEqual({ ok: true })
  })
})

describe('N7: an app that never used the bridge', () => {
  it('writes no state file', () => {
    world.service.start()
    world.service.dispose()
    expect(existsSync(world.statePath)).toBe(false)
  })
})

describe('L5: files of background agents', () => {
  it('are read again only after they changed', async () => {
    await world.connect()
    const agent = world.agentSays(toolUse('t1', 'Bash', { extra: { isSidechain: true } }))
    const reads = (): number => opened.filter((path) => path === agent).length
    world.slack.reply('hello')
    await world.rounds(5)
    expect(reads()).toBe(1)
    world.agentSays(toolResult('t1', 'x', { isSidechain: true }))
    await world.rounds()
    expect(reads()).toBe(2)
    expect(world.writes).toEqual([paste('hello '), '\r'])
  })
})

describe('L7: a deleted transcript', () => {
  it('is reported once and ends the connection', async () => {
    await world.connect()
    rmSync(world.transcript)
    await world.rounds(3)
    expect(world.failures).toEqual([{ paneStableId: PANE, reason: 'transcript_gone' }])
    expect(world.isConnected()).toBe(false)
    expect(world.slack.posted()).toEqual([expect.stringMatching(/log of this Claude session was deleted/)])
  })
})

describe('a session that is about to be closed', () => {
  it('is settled once the thread has everything Claude said', async () => {
    expect(world.service.isSettled(PANE)).toBe(true) // no thread
    await world.connect()
    expect(world.service.isSettled(PANE)).toBe(true)
    world.say(userPrompt('go'), assistantText('the answer'), turnDuration())
    expect(world.service.isSettled(PANE)).toBe(false) // not read yet
    world.slack.fail('chat.postMessage', { ok: false, error: 'internal_error' })
    await world.rounds()
    expect(world.service.isSettled(PANE)).toBe(false) // read, not posted
    await world.rounds(3, 60_000)
    expect(world.slack.posted()).toEqual(['the answer'])
    expect(world.service.isSettled(PANE)).toBe(true)
  })

  it('is not settled while a reply waits for Claude or its turn has not begun', async () => {
    await world.connect()
    world.say(userPrompt('go'))
    world.slack.reply('and this')
    await world.rounds()
    expect(world.service.isSettled(PANE)).toBe(false)
    world.say(assistantText('done'), turnDuration())
    await world.rounds()
    expect(world.writes).toEqual([paste('and this '), '\r'])
    expect(world.service.isSettled(PANE)).toBe(false)
  })

  it('tells the thread once that it was closed, also when the terminal goes at the same time', async () => {
    await world.connect()
    const closing = world.service.sessionClosed(PANE)
    expect(world.isConnected()).toBe(false)
    world.isPaneOpen = false
    await closing
    await world.rounds(2)
    expect(world.slack.posted()).toEqual(['The session was closed on the Mac. Replies here no longer reach Claude.'])
    await world.service.sessionClosed(PANE)
    expect(world.slack.posted()).toHaveLength(1)
  })

  it('is found by its transcript, connected or not, but not behind a nested one', async () => {
    expect(world.service.transcriptOf(PANE)).toBe(world.transcript)
    world.switchSession('nested', false)
    expect(world.service.transcriptOf(PANE)).toBeNull()
    world.isPaneOpen = false
    expect(world.service.transcriptOf(PANE)).toBeNull()
  })
})
