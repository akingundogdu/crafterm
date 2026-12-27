import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { newPromptState, nextPrompt } from '@core/services/terminal.manager/terminal.manager.utils'
import { SessionCloseService } from '@services/session-close/session-close.service'
import {
  assistantText,
  enqueued,
  interrupted,
  lineClock,
  localCommand,
  metaPrompt,
  queuedPrompt,
  shellCommand,
  taskNotification,
  thinking,
  toolResult,
  toolUse,
  turnDuration,
  userPrompt
} from '../slack/transcript-lines'

vi.mock('electron', () => ({ app: { isPackaged: true }, BrowserWindow: { getAllWindows: () => [] } }))

const PANE = 'pane-1'

class World {
  readonly root = mkdtempSync(join(tmpdir(), 'session-close-'))
  readonly dir = join(this.root, 'session-close')
  readonly transcript = join(this.root, 'session.jsonl')
  clock = 1_800_000_000_000
  startedAt = this.clock - 60_000
  foreground: string | null = 'claude'
  isPaneOpen = true
  waitingAt: number | null = null
  hasTranscript = true
  isSlackSettled = true
  isShuttingDown = false
  busy = new Set<string>()
  prompt = newPromptState()
  asked: string[] = []
  ended: string[] = []
  service = new SessionCloseService({
    dir: () => this.dir,
    terminal: (id) =>
      this.isPaneOpen && id === PANE
        ? { startedAt: this.startedAt, foreground: () => this.foreground, write: () => {}, dismiss: () => {}, prompt: () => this.prompt }
        : null,
    isBusy: (id) => this.busy.has(id),
    waitingSince: () => this.waitingAt,
    transcriptPath: () => (this.hasTranscript ? this.transcript : null),
    isSlackSettled: () => this.isSlackSettled,
    endSlack: (id) => this.ended.push(id),
    askWindow: (id) => this.asked.push(id),
    isShuttingDown: () => this.isShuttingDown,
    now: () => this.clock
  })

  constructor() {
    lineClock.now = () => this.clock
    writeFileSync(this.transcript, '')
    this.say(userPrompt('bitti ise kapat'))
    this.pass(1000)
    this.say(toolUse('t1'))
    this.pass(1000)
  }

  say(...lines: string[]): void {
    appendFileSync(this.transcript, lines.map((l) => l + '\n').join(''))
  }

  pass(ms: number): void {
    this.clock += ms
  }

  tick(ms = 2000): void {
    this.pass(ms)
    this.service.tick()
  }

  file(name: string, content: string, writtenAt = this.clock): void {
    const path = join(this.dir, name)
    writeFileSync(path, content)
    utimesSync(path, writtenAt / 1000, writtenAt / 1000)
  }

  valid = (at = this.clock): string => `{"v":1,"at":${Math.floor(at / 1000)}}\n`

  request(): void {
    this.file(PANE, this.valid())
  }

  // The turn goes on after the call of the script and ends.
  endTurn(): void {
    this.pass(100)
    this.say(toolResult('t1'))
    this.pass(1000)
    this.say(assistantText('closing'))
    this.pass(100)
    this.say(turnDuration())
  }

  decide(over: { otherPaneIds?: string[]; hasOpenWork?: boolean } = {}): string {
    return this.service.decide({ paneStableId: PANE, otherPaneIds: [], hasOpenWork: false, ...over })
  }
}

let world: World
let logs: string[]
beforeEach(() => {
  logs = []
  for (const level of ['info', 'warn'] as const) {
    vi.spyOn(console, level).mockImplementation((line: unknown) => void logs.push(String(line)))
  }
  world = new World()
  world.service.start()
})
afterEach(() => {
  world.service.dispose()
  rmSync(world.root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('a session that asks to be closed', () => {
  it('is closed once its turn is over, and only once', () => {
    world.request()
    world.tick()
    expect(readdirSync(world.dir)).toEqual([])
    expect(world.asked).toEqual([])
    world.endTurn()
    world.tick()
    world.tick()
    expect(world.asked).toEqual([PANE])
    expect(world.decide()).toBe('unload')
    expect(world.ended).toEqual([PANE])
    expect(world.decide()).toBe('drop')
    world.tick()
    expect(world.asked).toEqual([PANE])
    expect(logs).toEqual([
      '[session-close] pane-1 requested',
      '[session-close] pane-1 window asked',
      '[session-close] pane-1 closed'
    ])
  })

  it('waits for the thread to have everything', () => {
    world.isSlackSettled = false
    world.request()
    world.endTurn()
    world.tick()
    expect(world.asked).toEqual([])
    world.isSlackSettled = true
    world.tick()
    expect(world.asked).toEqual([PANE])
  })

  it.each([
    ['a terminal that runs something', { otherPaneIds: ['pane-2', 'pane-3'] }],
    ['something only the window sees', { hasOpenWork: true }]
  ])('is not unloaded beside %s, and stays connected', (_name, tab) => {
    world.busy.add('pane-3')
    world.request()
    world.endTurn()
    world.tick()
    expect(world.decide(tab)).toBe('keep')
    expect(world.ended).toEqual([])
    expect(logs.at(-1)).toBe('[session-close] pane-1 marked as done, not unloaded: other_terminal_busy')
  })

  it('is unloaded beside terminals with nothing running', () => {
    world.request()
    world.endTurn()
    world.tick()
    expect(world.decide({ otherPaneIds: ['pane-2'] })).toBe('unload')
  })
})

describe('the end of the turn', () => {
  const isAsked = (): boolean => {
    world.tick()
    return world.asked.length > 0
  }

  it('is not a permission prompt, which sets the waiting mark too', () => {
    world.request()
    world.waitingAt = world.clock + 1000
    expect(isAsked()).toBe(false)
  })

  it('is not the end of the turn before', () => {
    world.say(toolResult('t1'), assistantText('old'), turnDuration())
    world.pass(1000)
    world.request()
    world.waitingAt = world.clock + 500
    expect(isAsked()).toBe(false)
  })

  it('is not the final text with the waiting mark, because a stop hook may send Claude on', () => {
    world.request()
    world.pass(100)
    world.say(toolResult('t1'), assistantText('closing'))
    world.waitingAt = world.clock + 100
    expect(isAsked()).toBe(false)
    world.say(metaPrompt('Stop hook feedback: go on'), toolUse('t2'))
    world.pass(60_000)
    expect(isAsked()).toBe(false)
    world.say(toolResult('t2'), assistantText('now done'), turnDuration())
    expect(isAsked()).toBe(true)
  })

  // What Claude Code writes when a script of the turn ends while Claude works, or after it.
  it.each([
    ['an event of a script', '<event kind="repl-eval" eval="3">x</event>'],
    ['a task notification', ' <task-notification>x</task-notification>'],
    ['a message of an agent', '<agent-message from="a">x</agent-message>'],
    ['a message of another session', '<cross-session-message>x</cross-session-message>']
  ])('is not disturbed by %s, whose own turn is waited for', (_name, text) => {
    world.request()
    world.pass(100)
    world.say(enqueued(text), JSON.stringify({ type: 'queue-operation', operation: 'remove' }))
    world.endTurn()
    world.pass(100)
    world.say(enqueued(text))
    expect(isAsked()).toBe(false)
    world.say(JSON.stringify({ type: 'queue-operation', operation: 'dequeue' }), userPrompt(text, 'queued'), userPrompt(text))
    world.pass(60_000)
    expect(isAsked()).toBe(false)
    world.say(assistantText('seen'), turnDuration())
    expect(isAsked()).toBe(true)
    expect(logs.join()).not.toContain('dropped')
  })

  it('is not trusted while an event may still wake Claude, and is after one that did not', () => {
    const dequeued = (): string =>
      JSON.stringify({ type: 'queue-operation', operation: 'dequeue', timestamp: new Date(world.clock).toISOString() })
    world.request()
    world.endTurn()
    world.pass(60_000)
    world.say(enqueued('<event kind="repl-eval" eval="3">x</event>'), dequeued())
    world.pass(1000)
    expect(isAsked()).toBe(false)
    world.pass(5000)
    expect(isAsked()).toBe(true)
  })

  it('is not disturbed by a prompt that only mentions an event: that one counts', () => {
    world.request()
    world.endTurn()
    world.pass(100)
    world.say(enqueued('what is <event kind="repl-eval"> for?'))
    expect(isAsked()).toBe(false)
    expect(logs.at(-1)).toContain('dropped: new_prompt')
  })

  it('is not trusted right after Enter, before the prompt is in the transcript', () => {
    world.request()
    world.endTurn()
    world.pass(1000)
    world.prompt = nextPrompt(nextPrompt(world.prompt, 'wait', world.clock), '\r', world.clock)
    expect(isAsked()).toBe(false)
    world.pass(5000) // it sent nothing: a dialog, or a command without a trace
    expect(isAsked()).toBe(true)
  })

  it('is seen after a quiet while without the stop hook', () => {
    world.request()
    world.pass(100)
    world.say(toolResult('t1'), assistantText('closing'))
    world.pass(15_000)
    expect(isAsked()).toBe(true)
  })

  it('is seen when Claude ends without a word, but not while it thinks', () => {
    world.request()
    world.pass(100)
    world.say(toolResult('t1'), thinking('x', 'm9'))
    world.pass(60_000)
    expect(isAsked()).toBe(false)
    world.waitingAt = world.clock
    expect(isAsked()).toBe(true)
  })

  it('is not trusted at once while a prompt from before the request is queued', () => {
    world.pass(-500)
    world.say(enqueued('and then this'))
    world.pass(500)
    world.request()
    world.endTurn()
    expect(isAsked()).toBe(false)
    world.say(userPrompt('and then this', 'queued'))
    world.tick()
    expect(logs.at(-1)).toContain('dropped: new_prompt')
  })

  it('does not wait for ever for a prompt that left the queue unseen', () => {
    world.pass(-500)
    world.say(enqueued('lost'))
    world.pass(500)
    world.request()
    world.endTurn()
    world.pass(15_000)
    expect(isAsked()).toBe(true)
  })

  it('is trusted at once when the queue was emptied', () => {
    world.pass(-500)
    world.say(enqueued('gone'), JSON.stringify({ type: 'queue-operation', operation: 'remove' }))
    world.pass(500)
    world.request()
    world.endTurn()
    expect(isAsked()).toBe(true)
  })

  it('comes after the turn of a task notification', () => {
    world.request()
    world.endTurn()
    world.pass(100)
    world.say(enqueued('<task-notification>x</task-notification>'), JSON.stringify({ type: 'queue-operation', operation: 'dequeue' }), taskNotification())
    expect(isAsked()).toBe(false)
    world.say(assistantText('done'), turnDuration())
    expect(isAsked()).toBe(true)
  })
})

describe('what ends a request without closing', () => {
  it.each([
    ['a prompt', () => world.say(userPrompt('wait')), 'new_prompt'],
    ['a queued prompt', () => world.say(enqueued('wait')), 'new_prompt'],
    ['a prompt that reached the turn', () => world.say(queuedPrompt('human')), 'new_prompt'],
    ['a prompt sent from the queue', () => world.say(userPrompt('wait', 'queued')), 'new_prompt'],
    ['a shell command', () => world.say(...shellCommand()), 'new_prompt'],
    ['a command of Claude Code', () => world.say(...localCommand()), 'new_prompt'],
    ['an interrupt', () => world.say(interrupted()), 'interrupted'],
    ['the end of Claude', () => void (world.foreground = 'zsh'), 'no_claude'],
    ['a closed terminal', () => void (world.isPaneOpen = false), 'terminal_gone'],
    ['another terminal of the same pane', () => void (world.startedAt = world.clock), 'terminal_gone']
  ])('%s', (_name, act, reason) => {
    world.request()
    world.tick()
    world.endTurn()
    world.pass(100)
    act()
    world.tick()
    world.tick()
    expect(world.asked).toEqual([])
    expect(logs.at(-1)).toBe(`[session-close] pane-1 dropped: ${reason}`)
  })

  it('a prompt typed after the window was asked', () => {
    world.request()
    world.endTurn()
    world.tick()
    world.pass(100)
    world.say(userPrompt('wait'))
    expect(world.decide()).toBe('drop')
    expect(world.ended).toEqual([])
    expect(logs.at(-1)).toContain('dropped: new_prompt')
  })

  it('a window that does not answer', () => {
    world.request()
    world.endTurn()
    world.tick()
    world.tick(31_000)
    expect(logs.at(-1)).toContain('dropped: no_window')
    expect(world.decide()).toBe('drop')
  })

  it.each([
    ['turn_running', () => {}],
    ['slack_pending', () => (world.endTurn(), (world.isSlackSettled = false))],
    ['draft', () => (world.endTurn(), (world.prompt = nextPrompt(world.prompt, 'half a thou', world.clock)))],
    ['no_transcript', () => void (world.hasTranscript = false)]
  ])('five minutes of %s', (reason, act) => {
    world.request()
    act()
    world.tick()
    world.tick(4 * 60_000)
    expect(logs).toHaveLength(1)
    world.tick(61_000)
    expect(logs.at(-1)).toBe(`[session-close] pane-1 given up: ${reason}`)
    expect(world.asked).toEqual([])
  })

  it('a draft that begins once the window was asked only holds it back', () => {
    world.request()
    world.endTurn()
    world.tick()
    world.prompt = nextPrompt(world.prompt, 'half a thou', world.clock)
    expect(world.decide()).toBe('drop')
    world.prompt = newPromptState()
    world.tick()
    expect(world.asked).toEqual([PANE, PANE])
    expect(world.decide()).toBe('unload')
  })

  it('the app quitting', () => {
    world.request()
    world.endTurn()
    world.tick()
    world.isShuttingDown = true
    expect(world.decide()).toBe('drop')
  })
})

describe('the request files', () => {
  it.each([
    ['no JSON', () => world.file(PANE, 'close')],
    ['another version', () => world.file(PANE, '{"v":2,"at":1800000000}')],
    ['a further field', () => world.file(PANE, `{"v":1,"at":${world.clock / 1000},"pane":"pane-2"}`)],
    ['a list', () => world.file(PANE, '[]')],
    ['a text as time', () => world.file(PANE, '{"v":1,"at":"1800000000"}')],
    ['an old time', () => world.file(PANE, world.valid(world.clock - 11 * 60_000))],
    ['a time to come', () => world.file(PANE, world.valid(world.clock + 5 * 60_000))],
    ['an old file', () => world.file(PANE, world.valid(), world.clock - 11 * 60_000)],
    ['too much text', () => world.file(PANE, world.valid() + ' '.repeat(300))],
    ['a hidden name', () => world.file('.pane-1', world.valid())],
    ['a pane that is not open', () => world.file('pane-2', world.valid())],
    ['a folder', () => mkdirSync(join(world.dir, PANE))],
    ['a link', () => symlinkSync(world.transcript, join(world.dir, PANE))]
  ])('%s is removed and ignored', (_name, put) => {
    put()
    world.endTurn()
    world.tick()
    world.tick()
    expect(readdirSync(world.dir)).toEqual([])
    expect(existsSync(world.transcript)).toBe(true)
    expect(world.asked).toEqual([])
    expect(logs).toEqual([expect.stringMatching(/file ignored: (malformed|pane_not_open)$/)])
  })

  it('from before the start are removed and never acted on', () => {
    world.service.dispose()
    world.request()
    world.endTurn()
    world.service.start()
    world.tick()
    expect(readdirSync(world.dir)).toEqual([])
    expect(world.asked).toEqual([])
  })

  it('are not looked for behind a link to another folder', () => {
    const other = join(world.root, 'other')
    mkdirSync(other)
    writeFileSync(join(other, 'keep'), '')
    rmSync(world.dir, { recursive: true })
    symlinkSync(other, world.dir)
    world.service.dispose()
    world.service.start()
    world.tick()
    expect(readdirSync(other)).toEqual(['keep'])
  })

  it('from before the terminal was opened again close nothing', () => {
    world.request()
    world.endTurn()
    world.startedAt = world.clock
    world.tick()
    expect(world.asked).toEqual([])
  })

  it('that are still being written are left alone for a moment', () => {
    world.file('.tmp.abc123', '')
    world.tick()
    expect(readdirSync(world.dir)).toEqual(['.tmp.abc123'])
    world.tick(61_000)
    expect(readdirSync(world.dir)).toEqual([])
  })
})
