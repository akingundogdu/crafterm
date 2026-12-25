import { describe, it, expect } from 'vitest'
import {
  buildCreatePayload,
  buildCreateScript,
  isProjectKey,
  isSafePaneId,
  loggableRef,
  parseCreateOutput,
  parseLink
} from '@services/pm-ticket/pm-ticket.utils'

const TASK_ID = '11111111-1111-4111-8111-111111111111'
const PROJECT_ID = '22222222-2222-4222-8222-222222222222'

const RESULT = {
  ok: true,
  key: 'ABC-42',
  taskId: TASK_ID,
  projectId: PROJECT_ID,
  release: '3.0.0',
  title: 'Add a settings screen',
  description: '## Goal',
  slug: 'add-settings-screen',
  error: null
}

function envelope(result: unknown, over: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: 'result', is_error: false, result: 'done', structured_output: result, ...over })
}

const parse = (stdout: string) => parseCreateOutput(stdout, 'ABC')
const reasonOf = (stdout: string): string | null => {
  const parsed = parse(stdout)
  return parsed.ok ? null : parsed.reason
}

describe('buildCreateScript', () => {
  const script = buildCreateScript()

  it('replaces the shell with a headless haiku run of /crafterm-ticket-create', () => {
    expect(script.startsWith("exec claude '-p' '/crafterm-ticket-create --headless' '--model' 'haiku' '--effort' 'low'")).toBe(true)
    expect(script).toContain("'--output-format' 'json'")
    expect(script).toContain("'--no-session-persistence' '--permission-mode' 'dontAsk'")
    expect(script).toContain("'--tools' 'Bash,Read' '--allowedTools'")
    expect(script).toContain("'--disallowedTools' 'Edit,Write,Agent'")
  })

  it('allows only the PM tools, the release script and the skill files, as one argument', () => {
    const allowed = /'--allowedTools' '([^']*)'/.exec(script)?.[1].split(',')
    expect(allowed).toEqual([
      'mcp__pianopal-pm__pm_list_projects',
      'mcp__pianopal-pm__pm_list_columns',
      'mcp__pianopal-pm__pm_list_releases',
      'mcp__pianopal-pm__pm_list_assignees',
      'mcp__pianopal-pm__pm_list_tasks',
      'mcp__pianopal-pm__pm_get_task',
      'mcp__pianopal-pm__pm_create_release',
      'mcp__pianopal-pm__pm_create_task',
      'Bash(~/.claude/scripts/pm-active-release.sh:*)',
      'Read(~/.claude/skills/pm-ticket/**)'
    ])
  })

  it('carries a strict schema for the result', () => {
    const schema = JSON.parse(/'--json-schema' '([^']*)'/.exec(script)?.[1] ?? '')
    expect(schema.type).toBe('object')
    expect(schema.additionalProperties).toBe(false)
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(RESULT).sort())
    expect(schema.required).toEqual(['ok', 'key', 'taskId', 'projectId', 'release', 'title', 'slug', 'error'])
  })
})

describe('buildCreatePayload', () => {
  it('sends the request as JSON, without the cwd, and never as a dry run', () => {
    const payload = buildCreatePayload({
      cwd: '/repos/alpha',
      request: 'say "hi"; rm -rf $HOME',
      title: 'hi',
      projectKey: 'ABC',
      base: 'main',
      ref: 'task-1',
      retrySince: null
    })
    expect(JSON.parse(payload)).toEqual({
      request: 'say "hi"; rm -rf $HOME',
      title: 'hi',
      projectKey: 'ABC',
      base: 'main',
      ref: 'task-1',
      retrySince: null,
      dryRun: false
    })
  })
})

describe('parseCreateOutput', () => {
  it('returns the validated ticket', () => {
    expect(parse(envelope(RESULT))).toEqual({
      ok: true,
      ticket: {
        key: 'ABC-42',
        taskId: TASK_ID,
        projectId: PROJECT_ID,
        release: '3.0.0',
        title: 'Add a settings screen',
        slug: 'add-settings-screen'
      }
    })
  })

  it('accepts a ticket without a release', () => {
    expect(parse(envelope({ ...RESULT, release: null }))).toMatchObject({ ok: true, ticket: { release: null } })
  })

  it('finds the result behind whatever the startup files print', () => {
    expect(reasonOf(`welcome back\n{"theme":"dark"}\n${envelope(RESULT)}\n`)).toBeNull()
    // A terminal title sequence and a stray JSON object on the very same line.
    expect(reasonOf(`\x1b]0;zsh\x07{"theme":"dark"} ${envelope(RESULT)}\nbye\n`)).toBeNull()
  })

  it('reads the last result of a verbose run, which prints an array of messages', () => {
    const out = `[{"type":"system"},{"type":"assistant"},${envelope(RESULT)}]`
    expect(reasonOf(out)).toBeNull()
  })

  it('reports output with no usable result as bad_output', () => {
    expect(reasonOf('')).toBe('bad_output')
    expect(reasonOf('command output, no json')).toBe('bad_output')
    expect(reasonOf('{"type":"result","structured_out')).toBe('bad_output')
    expect(reasonOf(envelope(undefined))).toBe('bad_output')
    expect(reasonOf(envelope({ key: 'ABC-42' }))).toBe('bad_output')
  })

  it('reports is_error as claude_error, with what Claude said', () => {
    expect(parse(envelope(undefined, { is_error: true, result: 'Credit balance is too low' }))).toEqual({
      ok: false,
      reason: 'claude_error',
      message: 'Claude reported an error. Credit balance is too low'
    })
  })

  it('reports ok: false as not_created, with the reason on one short line', () => {
    const parsed = parse(envelope({ ...RESULT, ok: false, key: null, error: `No project\n\x1b[31m${'x'.repeat(500)}` }))
    expect(parsed).toMatchObject({ ok: false, reason: 'not_created' })
    if (parsed.ok) return
    expect(parsed.message.startsWith('The ticket was not created. No project [31mxxx')).toBe(true)
    expect(parsed.message.length).toBeLessThan(240)
  })

  it.each([
    ['no key', { key: null }],
    ['a lower-case key', { key: 'abc-42' }],
    ['a key with more behind it', { key: 'ABC-42; ls' }],
    ['a key of another project', { key: 'XYZ-42' }],
    ['a key whose prefix only starts the same', { key: 'ABCD-42' }],
    ['a task id that is no UUID', { taskId: '42' }],
    ['a missing project id', { projectId: null }],
    ['a release that is no string', { release: 3 }],
    ['an empty title', { title: '  ' }],
    ['a slug that is no string', { slug: null }]
  ])('refuses %s as invalid_ticket', (_name, over) => {
    expect(reasonOf(envelope({ ...RESULT, ...over }))).toBe('invalid_ticket')
  })

  it('strips control characters from the title, which is typed into a terminal', () => {
    expect(parse(envelope({ ...RESULT, title: 'Add\x15 a\r\nscreen' }))).toMatchObject({
      ok: true,
      ticket: { title: 'Add a screen' }
    })
  })
})

describe('the ids', () => {
  it('lets only a plain ref into the log', () => {
    expect(loggableRef('task-1a')).toBe('task-1a')
    for (const bad of ['', 'two words', 'a\nb', 'x'.repeat(65), 7]) expect(loggableRef(bad)).toBe('invalid')
  })

  it('accepts a prefix that can start a ticket key', () => {
    expect(isProjectKey('ABC')).toBe(true)
    expect(isProjectKey('A2')).toBe(true)
    for (const bad of ['', 'abc', '2A', 'A-B', 'A B']) expect(isProjectKey(bad)).toBe(false)
  })

  it('refuses a pane id that could leave the dir or hide', () => {
    expect(isSafePaneId('pane-1')).toBe(true)
    for (const bad of ['', '../x', 'a/b', '.tmp', undefined]) expect(isSafePaneId(bad)).toBe(false)
  })
})

describe('parseLink', () => {
  const link = { key: 'ABC-42', taskId: TASK_ID, projectId: PROJECT_ID, release: null }

  it('reads a link line and drops anything extra', () => {
    expect(parseLink(`${JSON.stringify({ ...link, note: 'x' })}\n`)).toEqual(link)
  })

  it('returns null for malformed content', () => {
    for (const bad of ['', 'ABC-42', '[]', '{"key":"ABC-42"}', JSON.stringify({ ...link, key: 'nope' })]) {
      expect(parseLink(bad)).toBeNull()
    }
  })
})
