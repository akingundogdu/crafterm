import { describe, it, expect } from 'vitest'
import {
  DEFAULT_SESSION_COMMAND,
  idleClaudePaneIds,
  parseSessionCommand,
  sessionCommandInput
} from '@views/session-command/session-command'

describe('parseSessionCommand', () => {
  it('falls back to the defaults for a missing or non-object value', () => {
    expect(parseSessionCommand(undefined)).toEqual(DEFAULT_SESSION_COMMAND)
    expect(parseSessionCommand('compact')).toEqual(DEFAULT_SESSION_COMMAND)
    expect(parseSessionCommand(null)).toEqual(DEFAULT_SESSION_COMMAND)
  })

  it('keeps valid fields, trimmed', () => {
    expect(parseSessionCommand({ title: '  Wrap up  ', command: ' /exit ' })).toEqual({
      title: 'Wrap up',
      command: '/exit'
    })
  })

  it('falls back per field when a field is empty or not a string', () => {
    expect(parseSessionCommand({ title: '   ', command: 42 })).toEqual(DEFAULT_SESSION_COMMAND)
    expect(parseSessionCommand({ title: 'Wrap up', command: '' })).toEqual({
      title: 'Wrap up',
      command: DEFAULT_SESSION_COMMAND.command
    })
  })
})

describe('idleClaudePaneIds', () => {
  it('keeps loaded Claude panes that are idle and not working, in order', () => {
    const ids = idleClaudePaneIds([
      { id: 'a', isClaude: true, isWorking: false, claudeStatus: 'idle' },
      { id: 'b', isClaude: true, isWorking: true, claudeStatus: 'idle' },
      { id: 'c', isClaude: false, isWorking: false, claudeStatus: 'idle' },
      { id: 'd', isClaude: true, isWorking: false, claudeStatus: 'idle' }
    ])
    expect(ids).toEqual(['a', 'd'])
  })

  it('skips a session waiting on a question and one whose state is unknown', () => {
    const ids = idleClaudePaneIds([
      { id: 'q', isClaude: true, isWorking: false, claudeStatus: 'question' },
      { id: 'u', isClaude: true, isWorking: false },
      { id: 'i', isClaude: true, isWorking: false, claudeStatus: 'idle' }
    ])
    expect(ids).toEqual(['i'])
  })

  it('returns nothing when every Claude pane is working or none exist', () => {
    expect(idleClaudePaneIds([{ id: 'a', isClaude: true, isWorking: true, claudeStatus: 'in-progress' }])).toEqual([])
    expect(idleClaudePaneIds([{ id: 'z', isClaude: false, isWorking: false }])).toEqual([])
    expect(idleClaudePaneIds([])).toEqual([])
  })
})

describe('sessionCommandInput', () => {
  it('types the command followed by Enter', () => {
    expect(sessionCommandInput('/compact')).toBe('/compact\r')
  })
})
