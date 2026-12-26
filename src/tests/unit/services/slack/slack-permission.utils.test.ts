import { describe, it, expect } from 'vitest'
import {
  formatPermission,
  parsePermissionAnswer,
  parsePermissionPrompt,
  permissionOutput,
  showHidden,
  type PermissionPrompt
} from '@services/slack/slack-permission.utils'
import { SLACK_TEXT_MAX, unescapeSlack } from '@services/slack/slack-text.utils'

const HOOK = {
  session_id: 's1',
  cwd: '/work',
  hook_event_name: 'PermissionRequest',
  tool_name: 'Bash',
  tool_input: { command: 'ls' }
}
const prompt = (toolName: string, toolInput: Record<string, unknown>, cwd = '/work'): PermissionPrompt => ({
  sessionId: 's1',
  cwd,
  toolName,
  toolInput
})

describe('what the hook may send', () => {
  it('takes a permission request and drops the fields it does not need', () => {
    expect(parsePermissionPrompt(JSON.stringify({ ...HOOK, permission_suggestions: [1] }))).toEqual(prompt('Bash', { command: 'ls' }))
  })

  it.each([
    'no json',
    'null',
    JSON.stringify([HOOK]),
    JSON.stringify({ ...HOOK, hook_event_name: 'PreToolUse' }),
    JSON.stringify({ ...HOOK, session_id: 5 }),
    JSON.stringify({ ...HOOK, tool_input: 'ls' }),
    JSON.stringify({ ...HOOK, tool_name: 'Bash\nDirectory: /safe' }),
    JSON.stringify({ ...HOOK, cwd: 'x'.repeat(1001) })
  ])('refuses malformed input (%#)', (payload) => {
    expect(parsePermissionPrompt(payload)).toBeNull()
  })
})

describe('how a request is shown', () => {
  it('shows the whole command, the directory and every other field', () => {
    const { text, isComplete } = formatPermission(3, prompt('Bash', { command: 'a\nb', run_in_background: true }))
    expect(isComplete).toBe(true)
    expect(text).toMatch(/^Permission request 3: Bash\nDirectory: \/work\nCommand:\n\| a\n\| b\nOther fields:\n/)
    expect(text).toContain('"run_in_background": true')
    expect(unescapeSlack(text)).toContain('Reply "yes 3" to allow it once, "no 3" to refuse it, or "no 3, <what to do instead>".')
  })

  it('shows the change of an edit, the content of a write, and JSON for the rest', () => {
    const edit = formatPermission(1, prompt('Edit', { file_path: '/f', old_string: 'x', new_string: 'y', replace_all: true })).text
    expect(edit).toContain('File:\n| /f\nReplace:\n| x\nWith:\n| y\nOther fields:')
    expect(edit).toContain('"replace_all": true')
    expect(formatPermission(1, prompt('Write', { file_path: '/f', content: 'text' })).text).toContain(
      'File:\n| /f\nNew content:\n| text\n\nReply'
    )
    expect(formatPermission(1, prompt('mcp__db__run', { sql: 'drop' })).text).toContain('Input:\n| {\n|   "sql": "drop"\n| }')
    expect(formatPermission(1, prompt('Bash', { command: 5 })).text).toContain('Input:\n| {\n|   "command": 5\n| }')
    expect(formatPermission(1, prompt('constructor', {})).text).toContain('Input:\n| {}')
  })

  it('M4: hides no "__proto__" field, at any depth', () => {
    const payload = JSON.stringify({ ...HOOK, tool_input: 0 }).replace(
      '"tool_input":0',
      '"tool_input":{"a":1,"__proto__":{"evil":true},"b":{"__proto__":{"deep":1}}}'
    )
    const parsed = parsePermissionPrompt(payload)
    const { text } = formatPermission(1, parsed ?? prompt('none', {}))
    expect(text.match(/"__proto__"/g)).toHaveLength(2)
    expect(text).toContain('"evil": true')
    expect(text).toContain('"deep": 1')
  })

  it.each([
    ['echo :x: a:white_check_mark:b', 'echo [U+003A]x: a[U+003A]white_check_mark:b'],
    [':a::b:', '[U+003A]a:[U+003A]b:'],
    [':+1: :şu-an:', '[U+003A]+1: [U+003A]şu-an:'],
    ['a: b http://x:80/', 'a: b http://x:80/']
  ])('M5: lets Slack draw no picture in %j', (text, shown) => {
    expect(showHidden(text)).toBe(shown)
  })

  it('escapes mentions and lets no line of the input pass for the message', () => {
    const { text } = formatPermission(1, prompt('Bash', { command: 'echo <!channel>\n\nReply "yes" & go' }))
    expect(text).toContain('| echo &lt;!channel&gt;\n| \n| Reply "yes" &amp; go')
  })

  it.each([
    [0x1b, '1B'],
    [0x0d, '0D'],
    [0x202e, '202E'],
    [0x2066, '2066'],
    [0x200b, '200B'],
    [0xa0, 'A0'],
    [0x2028, '2028'],
    [0x3164, '3164'],
    [0xe0041, 'E0041'],
    [0xd800, 'D800'],
    [0x1d159, '1D159'],
    [0xfffc, 'FFFC'],
    [0x334, '334'],
    [0x336, '336'],
    [0x338, '338'],
    [0x20d2, '20D2'],
    [0x20dd, '20DD'],
    [0x20e5, '20E5']
  ])('makes the character %i visible', (code, hex) => {
    expect(showHidden('a' + String.fromCodePoint(code) + 'b')).toBe('a[U+' + hex.padStart(4, '0') + ']b')
  })

  it.each([
    ['a\tb', 'a⇥b'],
    ['ls' + ' '.repeat(60) + '; rm x', 'ls[60 spaces]; rm x'],
    ['ls' + '\n '.repeat(30) + '\nrm x', 'ls\n[30 empty lines]\nrm x'],
    ['if x:\n        light = "é"\n\n    y', 'if x:\n        light = "é"\n\n    y']
  ])('names long blanks and leaves ordinary text alone (%#)', (text, shown) => {
    expect(showHidden(text)).toBe(shown)
  })

  it.each([
    ['x'.repeat(5000), '/work'],
    ['&'.repeat(1000), '/work'],
    [String.fromCodePoint(0x200b).repeat(1000), '/work'],
    ['ls', '/' + '<'.repeat(900)]
  ])('cuts a request that does not fit and says that it cannot be allowed (%#)', (command, cwd) => {
    const { text, isComplete } = formatPermission(1, prompt('Bash', { command }, cwd))
    expect(isComplete).toBe(false)
    expect(text.length).toBeLessThanOrEqual(SLACK_TEXT_MAX)
    expect(text).toContain('Command:\n| ')
    expect(text).toMatch(/\n\[cut\]\n\nThe request is too long.*cannot be allowed from Slack/)
    expect(text).toContain('Reply "no 1"')
    expect(text).not.toContain('"yes')
  })
})

describe('what counts as an answer', () => {
  it.each(['yes', 'Y', ' ok ', 'Allow', 'evet', 'EVET!', 'onay.', 'ONAYLA', 'yes\n'])('allows with %j', (text) => {
    expect(parsePermissionAnswer(text)).toEqual({ isAllow: true, number: null, reason: '' })
  })

  it.each(['no', 'N', 'Deny.', 'hayır', 'hayir', 'HAYIR', 'HAYİR', 'Hayır!', 'reddet', 'REDDET', 'no,'])('refuses with %j', (text) => {
    expect(parsePermissionAnswer(text)).toEqual({ isAllow: false, number: null, reason: '' })
  })

  it.each([
    ['no, use ls', null, 'use ls'],
    ['hayır: önce test et', null, 'önce test et'],
    ['HAYIR\nrun a &lt; b\nthen c', null, 'run a < b\nthen c'],
    ['no 2, use ls', 2, 'use ls']
  ])('takes the reason of %j', (text, number, reason) => {
    expect(parsePermissionAnswer(text)).toEqual({ isAllow: false, number, reason })
  })

  it.each([
    ['yes 2', true, 2],
    ['Evet #12.', true, 12],
    ['no 3', false, 3]
  ])('takes the number of %j', (text, isAllow, number) => {
    expect(parsePermissionAnswer(text)).toEqual({ isAllow, number, reason: '' })
  })

  it.each([
    'evet devam et ama testleri atla',
    'yes, but not that',
    'yes: go',
    'yes\nno',
    'no way',
    'yesterday',
    'yes yes',
    'yes 2 3',
    '2',
    '',
    '!',
    'okay?',
    'ye' + String.fromCodePoint(0x200b) + 's'
  ])('takes %j for something else', (text) => {
    expect(parsePermissionAnswer(text)).toBeNull()
  })
})

describe('the answer to Claude Code', () => {
  it('allows or refuses this one call and says nothing else', () => {
    expect(JSON.parse(permissionOutput({ isAllow: true, number: null, reason: '' }))).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } }
    })
    const refusal = permissionOutput({ isAllow: false, number: 1, reason: 'use "ls"\nthere' })
    expect(refusal).not.toContain('\n')
    expect(JSON.parse(refusal).hookSpecificOutput.decision).toEqual({ behavior: 'deny', message: 'use "ls"\nthere' })
    expect(JSON.parse(permissionOutput({ isAllow: false, number: 1, reason: '' })).hookSpecificOutput.decision.message).toBeTruthy()
  })
})
