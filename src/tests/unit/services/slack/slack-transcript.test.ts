import { afterEach, describe, it, expect } from 'vitest'
import {
  applyEntry,
  completeLines,
  entrypointOf,
  formatQuestion,
  hasOpenMenu,
  newTranscriptState,
  parseEntry,
  sessionPhase,
  wasIdleAt,
  type TranscriptState
} from '@services/slack/slack-transcript.utils'
import {
  QUESTION,
  apiError,
  assistantText,
  compaction,
  enqueued,
  interrupted,
  lineClock,
  localCommand,
  localCommandSystem,
  metaPrompt,
  queuedPrompt,
  shellCommand,
  taskNotification,
  thinking,
  toolResult,
  toolUse,
  turnDuration,
  userPrompt
} from './transcript-lines'

function read(...lines: string[]): { texts: string[]; phase: ReturnType<typeof sessionPhase> } {
  const state = newTranscriptState()
  const texts = lines.flatMap((l) => {
    const entry = parseEntry(l)
    return (entry && applyEntry(state, entry)) || []
  })
  return { texts, phase: sessionPhase(state) }
}

describe('text to post', () => {
  it('is only the finished text of a turn', () => {
    const { texts } = read(
      userPrompt('my prompt'),
      thinking('a thought', 'm1', 'tool_use'),
      assistantText('let me look', { id: 'm1', stop: 'tool_use' }),
      toolUse('t1', 'Bash', { message: 'm1', input: { command: 'ls' } }),
      toolResult('t1'),
      thinking('another thought', 'm2'),
      assistantText('Done.', { id: 'm2' })
    )
    expect(texts).toEqual(['Done.'])
  })

  it('leaves out sidechains, synthetic messages and other line types', () => {
    const { texts } = read(
      assistantText('from an agent', { extra: { isSidechain: true } }),
      assistantText('API error', { model: '<synthetic>' }),
      assistantText('a copy', { extra: { type: 'api-request-blob' } }),
      'not json',
      '[]'
    )
    expect(texts).toEqual([])
  })

  it('reads an agent file only when asked to', () => {
    const line = toolUse('t1', 'Bash', { extra: { isSidechain: true } })
    expect(parseEntry(line)).toBeNull()
    expect(parseEntry(line, true)).toMatchObject({ kind: 'assistant' })
  })
})

describe('session phase', () => {
  it('is busy until a turn has ended', () => {
    expect(read().phase.kind).toBe('busy')
    expect(read(assistantText('Done.'), userPrompt('go on')).phase.kind).toBe('busy')
    expect(read(thinking('hm', 'm1')).phase.kind).toBe('busy')
    expect(read(toolUse('t1'), toolResult('t1')).phase.kind).toBe('busy')
  })

  it('is idle after the final text, the turn record or an interrupt', () => {
    expect(read(assistantText('Done.')).phase.kind).toBe('idle')
    expect(read(userPrompt('go'), turnDuration()).phase.kind).toBe('idle')
    expect(read(toolUse('t1'), toolResult('t1'), interrupted()).phase.kind).toBe('idle')
  })

  it('names a pending tool call, one of several too', () => {
    const phase = read(toolUse('t1', 'Bash', { message: 'm' }), toolUse('t2', 'Edit', { message: 'm' }), toolResult('t1')).phase
    expect(phase).toMatchObject({ kind: 'tool', id: 't2' })
  })

  it('is a question only when nothing else is pending', () => {
    const lead = assistantText('Two ways.', { id: 'm', stop: 'tool_use' })
    const ask = toolUse('q1', 'AskUserQuestion', { message: 'm', input: QUESTION })
    expect(read(lead, ask).phase).toEqual({ kind: 'question', id: 'q1', input: QUESTION, lead: 'Two ways.' })
    expect(read(ask, toolUse('t1', 'Bash', { message: 'm' })).phase).toMatchObject({ kind: 'tool', id: 't1' })
  })

  it('treats the result of a rejected call without an interrupt as busy', () => {
    const { phase } = read(toolUse('q1', 'AskUserQuestion'), toolResult('q1', 'invalid input'))
    expect(phase.kind).toBe('busy')
  })
})

describe('lines that start no turn', () => {
  const shapes: [string, () => string[]][] = [
    ['a manual compaction', () => compaction('manual')],
    ['an automatic compaction', () => compaction('auto')],
    ['a local command', localCommand],
    ['a local command in system lines', localCommandSystem]
  ]

  it.each(shapes)('H4: %s keeps an idle session idle', (_name, lines) => {
    expect(read(assistantText('Done.'), ...lines()).phase.kind).toBe('idle')
  })

  it.each(shapes)('H4: %s keeps a running turn busy', (_name, lines) => {
    expect(read(userPrompt('go'), toolUse('t1'), toolResult('t1'), ...lines()).phase.kind).toBe('busy')
  })

  it.each([
    ['a prompt', () => [userPrompt('go')]],
    ['a skill text or a message of another session', () => [metaPrompt('do it')]],
    ['a task notification', () => [taskNotification()]],
    ['the output of a "!" command, which Claude answers', shellCommand]
  ])('H4: %s does start one', (_name, lines) => {
    expect(read(assistantText('Done.'), ...lines()).phase.kind).toBe('busy')
  })
})

describe('signs that the prompt was in use', () => {
  afterEach(() => {
    lineClock.now = Date.now
  })

  function stateOf(...steps: [at: number, lines: () => string | string[]][]): TranscriptState {
    const state = newTranscriptState()
    for (const [at, lines] of steps) {
      lineClock.now = () => at
      for (const line of [lines()].flat()) {
        const entry = parseEntry(line)
        if (entry) applyEntry(state, entry)
      }
    }
    return state
  }

  it.each(['typed', 'suggestion_accepted'])('a prompt with the source %s is one', (source) => {
    expect(stateOf([1_000, () => userPrompt('go', source)]).typedAt).toBe(1_000)
  })

  it.each([
    ['sent into the running turn', () => queuedPrompt('human')],
    ['sent as the next turn', () => userPrompt('x', 'queued')]
  ])('N1: a queued prompt %s counts from when it was typed', (_name, sent) => {
    expect(stateOf([1_000, () => enqueued('x')], [9_000, sent]).typedAt).toBe(1_000)
    expect(stateOf([9_000, sent]).typedAt).toBe(0)
  })

  it.each([
    ['a task notification', () => [taskNotification(), queuedPrompt('task-notification')]],
    ['a meta line', () => [metaPrompt('x')]],
    ['an answer or a tool result', () => [assistantText('x'), toolResult('t1')]],
    ['a compaction', () => compaction('auto')],
    ['a "!" command', shellCommand]
  ])('%s is none', (_name, lines) => expect(stateOf([1_000, lines]).typedAt).toBe(0))

  it.each([
    ['user lines', localCommand],
    ['system lines', localCommandSystem]
  ])('H3: a local command in %s closes one menu, a typed prompt all', (_name, lines) => {
    const command = stateOf([3_000, lines])
    expect(hasOpenMenu(command, [], [2_000])).toBe(false)
    expect(hasOpenMenu(command, [], [1_000, 2_000])).toBe(true)
    expect(hasOpenMenu(command, [], [4_000])).toBe(true)
    expect(hasOpenMenu(command, [2_000], [])).toBe(true)
    expect(hasOpenMenu(stateOf([3_000, () => userPrompt('go')]), [1_000], [2_000])).toBe(false)
  })

  it('R4: the output of a command that waited in the queue does not close a later menu', () => {
    // 1 s "/a" is queued, 2 s a prompt, 3 s "/model"; "/a" runs and finishes at 4 s.
    const state = stateOf([2_000, () => userPrompt('go')], [4_000, localCommand])
    expect(hasOpenMenu(state, [], [1_000, 2_000, 3_000])).toBe(true)
    expect(hasOpenMenu(state, [], [2_000, 3_000])).toBe(false)
  })

  it('R3: no turn runs from the turn_duration line or an interrupt until the next turn', () => {
    const state = stateOf(
      [1_000, () => userPrompt('go')],
      [5_000, () => assistantText('Done.')],
      [9_000, turnDuration],
      [12_000, () => userPrompt('more')],
      [14_000, interrupted]
    )
    expect([4_000, 8_000, 10_000, 13_000, 15_000].map((at) => wasIdleAt(state, at))).toEqual([false, false, true, false, true])
  })
})

describe('a script tool that makes calls of its own', () => {
  const script = (): string => toolUse('outer', 'REPL')
  const inner = (name: string, input?: unknown): string => toolUse('inner', name, { model: '<synthetic>', input })

  it('stays pending while its own call runs and after it', () => {
    expect(read(script(), inner('Bash')).phase.kind).toBe('tool')
    expect(read(script(), inner('Bash'), toolResult('inner')).phase).toMatchObject({ kind: 'tool', id: 'outer' })
  })

  it('may ask a question', () => {
    expect(read(script(), inner('AskUserQuestion', QUESTION)).phase).toMatchObject({ kind: 'question', id: 'inner' })
  })
})

describe('API errors', () => {
  it('L6: become one short line, without the message, until Claude answers again', () => {
    const { texts, phase } = read(apiError(), metaPrompt('retry'), apiError(), assistantText('Back.'), apiError())
    expect(texts).toEqual([expect.stringMatching(/API error/), 'Back.', expect.stringMatching(/API error/)])
    expect(texts.join()).not.toContain('API Error:')
    expect(phase.kind).toBe('idle')
  })
})

describe('helpers', () => {
  it('reads how a session was started', () => {
    expect(entrypointOf('{"a":1}\n{"entrypoint":"sdk-cli"}')).toBe('sdk-cli')
    expect(entrypointOf('{"text":"\\"entrypoint\\":\\"cli\\""}')).toBeNull()
  })

  it('returns complete lines with byte offsets', () => {
    const chunk = Buffer.from('é\nabc\nhalf')
    expect(completeLines(chunk, 10)).toEqual([
      { line: 'é', end: 13 },
      { line: 'abc', end: 17 }
    ])
  })

  it('writes a question with numbered options', () => {
    expect(formatQuestion(QUESTION)).toBe(
      'Claude asks:\n\nWhich way?\n1. Left - the short one\n2. Right\n\nReply in this thread to answer.'
    )
    expect(formatQuestion(null)).toContain('Reply in this thread')
  })
})
