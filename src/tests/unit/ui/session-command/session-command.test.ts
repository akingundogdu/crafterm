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
  it('keeps loaded Claude panes that are not working, in order', () => {
    const ids = idleClaudePaneIds([
      { id: 'a', isClaude: true, isWorking: false },
      { id: 'b', isClaude: true, isWorking: true },
      { id: 'c', isClaude: false, isWorking: false },
      { id: 'd', isClaude: true, isWorking: false }
    ])
    expect(ids).toEqual(['a', 'd'])
  })

  it('returns nothing when every Claude pane is working or none exist', () => {
    expect(idleClaudePaneIds([{ id: 'a', isClaude: true, isWorking: true }])).toEqual([])
    expect(idleClaudePaneIds([{ id: 'z', isClaude: false, isWorking: false }])).toEqual([])
    expect(idleClaudePaneIds([])).toEqual([])
  })
})

describe('sessionCommandInput', () => {
  it('types the command followed by Enter', () => {
    expect(sessionCommandInput('/compact')).toBe('/compact\r')
  })
})
