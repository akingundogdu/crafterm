import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('@services/channels.main', () => ({
  emit: () => {},
  Channel: { Claude: { SessionsChanged: 'claude:sessionsChanged' } }
}))
vi.mock('@core/services/claude-account/claude-account.service', () => ({
  realUsage: async () => null
}))

const { ClaudeService } = await import('@services/claude/claude.service')

// latestSession picks the newest jsonl in a cwd's project dir. With `ofSession`
// only that session itself or a continuation of it (a jsonl whose head carries
// the old id — what `claude --resume` produces when it rolls to a NEW id)
// qualifies, so a same-cwd sibling pane's session can't be captured by mistake.
describe('ClaudeService.latestSession', () => {
  const cwd = '/w/proj'
  let root: string
  let dir: string
  const service = new ClaudeService()

  const writeSession = (id: string, content: string, mtimeSec: number): void => {
    const file = join(dir, `${id}.jsonl`)
    writeFileSync(file, content)
    utimesSync(file, mtimeSec, mtimeSec)
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'crafterm-claude-'))
    process.env.CRAFTERM_CLAUDE_DIR = root
    dir = join(root, '-w-proj') // encodeClaudeCwd('/w/proj')
    mkdirSync(dir)
  })

  afterEach(() => {
    delete process.env.CRAFTERM_CLAUDE_DIR
    rmSync(root, { recursive: true, force: true })
  })

  it('returns the newest session when no constraint is given', () => {
    writeSession('old-session', '{}', 1000)
    writeSession('new-session', '{}', 2000)
    expect(service.latestSession(cwd)).toBe('new-session')
  })

  it('skips sessions not modified after `since`', () => {
    writeSession('old-session', '{}', 1000)
    expect(service.latestSession(cwd, 1_000_000)).toBe(null)
  })

  it('prefers the continuation of `ofSession` over a newer unrelated sibling', () => {
    writeSession('old-session', '{"sessionId":"old-session"}', 1000)
    writeSession('continuation', '{"resumedFrom":"old-session"}', 2000)
    writeSession('sibling', '{"sessionId":"sibling"}', 3000)
    expect(service.latestSession(cwd, 500, 'old-session')).toBe('continuation')
  })

  it('matches `ofSession` itself when the resume kept the same id', () => {
    writeSession('old-session', '{}', 2000)
    writeSession('sibling', '{}', 3000)
    expect(service.latestSession(cwd, 500, 'old-session')).toBe('old-session')
  })

  it('returns null when nothing matches `ofSession`', () => {
    writeSession('sibling', '{}', 3000)
    expect(service.latestSession(cwd, 500, 'old-session')).toBe(null)
  })

  it('applies `since` to `ofSession` candidates too', () => {
    writeSession('continuation', '{"resumedFrom":"old-session"}', 1000)
    expect(service.latestSession(cwd, 2000 * 1000, 'old-session')).toBe(null)
  })
})

// lastModel names the model actually in use for the status bar chip: the newest
// jsonl across every project dir, scanned from its tail for the last assistant
// record carrying a real `message.model`.
describe('ClaudeService.lastModel', () => {
  let root: string
  // A fresh service per test — lastModel caches its answer for 15s.
  let service: InstanceType<typeof ClaudeService>

  const assistant = (model: string, timestamp: string, speed?: string): string =>
    JSON.stringify({
      type: 'assistant',
      timestamp,
      message: { model, usage: speed ? { speed } : {} }
    })

  const writeSession = (proj: string, id: string, lines: string[], mtimeSec: number): void => {
    const dir = join(root, proj)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${id}.jsonl`)
    writeFileSync(file, lines.join('\n'))
    utimesSync(file, mtimeSec, mtimeSec)
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'crafterm-claude-model-'))
    process.env.CRAFTERM_CLAUDE_DIR = root
    service = new ClaudeService()
  })

  afterEach(() => {
    delete process.env.CRAFTERM_CLAUDE_DIR
    rmSync(root, { recursive: true, force: true })
  })

  it('returns the model + speed of the newest session across project dirs', () => {
    writeSession('-w-a', 'older', [assistant('claude-sonnet-4-5', '2026-08-01T10:00:00.000Z')], 1000)
    writeSession(
      '-w-b',
      'newer',
      [assistant('claude-opus-4-5-20251101', '2026-08-02T10:00:00.000Z', 'fast')],
      2000
    )
    expect(service.lastModel()).toEqual({
      model: 'claude-opus-4-5-20251101',
      speed: 'fast',
      at: Date.parse('2026-08-02T10:00:00.000Z')
    })
  })

  it('takes the last model in the file, not the first', () => {
    writeSession(
      '-w-a',
      'session',
      [
        assistant('claude-opus-4-5', '2026-08-01T10:00:00.000Z'),
        assistant('claude-sonnet-4-5', '2026-08-01T11:00:00.000Z')
      ],
      1000
    )
    expect(service.lastModel()?.model).toBe('claude-sonnet-4-5')
  })

  it('skips `<synthetic>` records and partial lines', () => {
    writeSession(
      '-w-a',
      'session',
      [
        assistant('claude-opus-4-5', '2026-08-01T10:00:00.000Z'),
        '{"type":"assistant","message":{"model":"<synthetic>"}}',
        '{"type":"assistant","messa'
      ],
      1000
    )
    expect(service.lastModel()?.model).toBe('claude-opus-4-5')
  })

  it('falls back to the file mtime when the record has no timestamp', () => {
    writeSession('-w-a', 'session', ['{"type":"assistant","message":{"model":"claude-opus-4-5"}}'], 1500)
    expect(service.lastModel()).toEqual({ model: 'claude-opus-4-5', speed: null, at: 1500 * 1000 })
  })

  it('returns null when no session carries a model', () => {
    writeSession('-w-a', 'session', ['{"type":"user","message":{"content":"hi"}}'], 1000)
    expect(service.lastModel()).toBe(null)
  })

  it('returns null when the projects dir does not exist', () => {
    process.env.CRAFTERM_CLAUDE_DIR = join(root, 'missing')
    expect(service.lastModel()).toBe(null)
  })

  it('serves a cached answer rather than re-reading on every call', () => {
    writeSession('-w-a', 'session', [assistant('claude-opus-4-5', '2026-08-01T10:00:00.000Z')], 1000)
    expect(service.lastModel()?.model).toBe('claude-opus-4-5')
    writeSession('-w-a', 'session2', [assistant('claude-sonnet-4-5', '2026-08-02T10:00:00.000Z')], 2000)
    expect(service.lastModel()?.model).toBe('claude-opus-4-5')
  })
})

const { endsWithQuestion } = await import('@services/claude/claude.utils')

// endsWithQuestion decides whether Claude's final text hands the turn back with a
// question — including the common "question, then a numbered options list" shape.
describe('endsWithQuestion', () => {
  it('detects text that ends on a question mark', () => {
    expect(endsWithQuestion('Should I continue?')).toBe(true)
    expect(endsWithQuestion('Should I continue?  \n\n')).toBe(true)
  })

  it('ignores trailing markdown emphasis around the question mark', () => {
    expect(endsWithQuestion('**Which one should we pick?**')).toBe(true)
  })

  it('detects a question followed by a numbered options list', () => {
    const text = [
      'My recommendation: 1 + 2.',
      '',
      'How should we proceed?',
      '1. Check the prod flag.',
      '2. Prepare the admin PR.',
      '3. Both.',
      '4. Neither for now.'
    ].join('\n')
    expect(endsWithQuestion(text)).toBe(true)
  })

  it('detects a question followed by a bulleted list with wrapped and nested lines', () => {
    const text = [
      'Which option do you want?',
      '',
      '- **Option A.** Keeps the code as is,',
      '  but costs extra credits.',
      '  - nested detail',
      '* Option B.'
    ].join('\n')
    expect(endsWithQuestion(text)).toBe(true)
  })

  it('does not treat a list after a plain statement as a question', () => {
    expect(endsWithQuestion('Changes made:\n1. Fixed the parser.\n2. Added tests.')).toBe(false)
  })

  it('does not treat a question earlier in the text as the final one', () => {
    expect(endsWithQuestion('Why did it fail?\n\nThe parser skipped the last line.')).toBe(false)
  })

  it('does not treat a heading lead-in before a list as a question', () => {
    expect(endsWithQuestion('## What changed?\n- Added the parser.\n- Fixed the tests.')).toBe(false)
  })

  it('does not treat a thematic break as a list item', () => {
    expect(endsWithQuestion('Should I continue?\n\n* * *')).toBe(false)
    expect(endsWithQuestion('Should I continue?\n\n---')).toBe(false)
  })

  it('does not treat a lone indented block without list items as a list', () => {
    expect(endsWithQuestion('Is this right?\n\n    const x = 1')).toBe(false)
  })

  it('returns false for empty text', () => {
    expect(endsWithQuestion('')).toBe(false)
  })
})

// sessionStatus reads the session jsonl tail and classifies the last turn.
describe('ClaudeService.sessionStatus', () => {
  const cwd = '/w/proj'
  let root: string
  const service = new ClaudeService()

  const writeSession = (lines: unknown[]): void => {
    const dir = join(root, '-w-proj')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'session.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'))
  }
  const assistantText = (text: string): unknown => ({
    type: 'assistant',
    message: { content: [{ type: 'text', text }], stop_reason: 'end_turn' }
  })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'crafterm-claude-status-'))
    process.env.CRAFTERM_CLAUDE_DIR = root
  })

  afterEach(() => {
    delete process.env.CRAFTERM_CLAUDE_DIR
    rmSync(root, { recursive: true, force: true })
  })

  it('reports a question when the reply ends on an options list after a question', () => {
    writeSession([assistantText('How should we proceed?\n1. Option A.\n2. Option B.')])
    expect(service.sessionStatus(cwd, 'session')).toBe('question')
  })

  it('reports idle when the reply ends on a plain statement', () => {
    writeSession([assistantText('Done. All tests pass.')])
    expect(service.sessionStatus(cwd, 'session')).toBe('idle')
  })

  it('reports in-progress while a tool call is unresolved', () => {
    writeSession([
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }], stop_reason: 'tool_use' } }
    ])
    expect(service.sessionStatus(cwd, 'session')).toBe('in-progress')
  })
})

// sessionDates tells when sessions started, for sidebar tabs saved without a date.
describe('ClaudeService.sessionDates', () => {
  let root: string
  const service = new ClaudeService()
  const at = (iso: string): string => JSON.stringify({ type: 'user', timestamp: iso })
  const write = (proj: string, id: string, content: string): void => {
    mkdirSync(join(root, proj), { recursive: true })
    writeFileSync(join(root, proj, `${id}.jsonl`), content)
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'crafterm-claude-dates-'))
    process.env.CRAFTERM_CLAUDE_DIR = root
  })
  afterEach(() => {
    delete process.env.CRAFTERM_CLAUDE_DIR
    rmSync(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('returns the first valid timestamp of each session, over all project dirs', () => {
    write('-w-a', 's1', [at('2026-01-02T03:04:05.678Z'), at('2026-01-01T00:00:00.000Z')].join('\n'))
    write('-w-b', 's2', ['{"type":"summary"}', 'null', '{broken', '{"timestamp":"soon"}', '{"timestamp":5}', at('2026-02-01T00:00:00.000Z')].join('\n'))
    write('-w-b', 'other', at('2026-03-01T00:00:00.000Z'))
    expect(service.sessionDates(['s1', 's2', 'missing'])).toEqual({
      s1: Date.parse('2026-01-02T03:04:05.678Z'),
      s2: Date.parse('2026-02-01T00:00:00.000Z')
    })
  })

  it('takes the earliest date of a session with files in two project dirs', () => {
    write('-w-a', 's1', at('2026-01-02T00:00:00.000Z'))
    write('-w-b', 's1', at('2026-01-01T00:00:00.000Z'))
    expect(service.sessionDates(['s1'])).toEqual({ s1: Date.parse('2026-01-01T00:00:00.000Z') })
  })

  it('reads past a long first record, but only the head of the file', () => {
    const long = (size: number): string => JSON.stringify({ type: 'x', text: 'y'.repeat(size) })
    write('-w-a', 'near', [long(100_000), at('2026-01-01T00:00:00.000Z')].join('\n'))
    write('-w-a', 'far', [long(300_000), at('2026-01-01T00:00:00.000Z')].join('\n'))
    write('-w-a', 'cut', JSON.stringify({ text: 'y'.repeat(300_000), timestamp: '2026-01-01T00:00:00.000Z' }))
    expect(service.sessionDates(['near', 'far', 'cut'])).toEqual({ near: Date.parse('2026-01-01T00:00:00.000Z') })
  })

  it('leaves out empty and unreadable files and ids that are not plain ids', () => {
    write('-w-a', 'empty', '')
    mkdirSync(join(root, '-w-a', 'dir.jsonl'))
    writeFileSync(join(root, 'plain-file'), 'x')
    write('-w-a', 'a.b', at('2026-01-01T00:00:00.000Z'))
    expect(service.sessionDates(['empty', 'dir', 'a.b', '../-w-a/empty', ''])).toEqual({})
  })

  it('finds nothing without a projects dir, and returns null when it cannot be read', () => {
    process.env.CRAFTERM_CLAUDE_DIR = join(root, 'none')
    expect(service.sessionDates(['s1'])).toEqual({})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    writeFileSync(join(root, 'file'), 'x')
    process.env.CRAFTERM_CLAUDE_DIR = join(root, 'file')
    expect(service.sessionDates(['s1'])).toBeNull()
  })
})
