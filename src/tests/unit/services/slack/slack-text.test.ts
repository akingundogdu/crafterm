import { describe, it, expect } from 'vitest'
import type { SlackMessage } from '@services/slack/slack.types'
import {
  escapeSlack,
  isNewerTs,
  oneLine,
  ownerReplies,
  stripControls,
  toPrompt,
  toSlackParts,
  unescapeSlack
} from '@services/slack/slack-text.utils'

const OWNER = 'U0OWNER01'
const BOT = 'U0BOT0001'

describe('outgoing text', () => {
  it('escapes what could mention people or channels', () => {
    expect(escapeSlack('<!channel> <@U0123456> a && b')).toBe('&lt;!channel&gt; &lt;@U0123456&gt; a &amp;&amp; b')
  })

  it('keeps a short text whole and drops an empty one', () => {
    expect(toSlackParts('  hello\nworld  ')).toEqual(['hello\nworld'])
    expect(toSlackParts(' \n ')).toEqual([])
  })

  it('splits a long text at a paragraph, then at a word', () => {
    expect(toSlackParts('aaaaaaaa\n\nbbbbbbbb', 12)).toEqual(['aaaaaaaa', 'bbbbbbbb'])
    expect(toSlackParts('aaaa bbbb cccc', 10)).toEqual(['aaaa bbbb', 'cccc'])
  })

  it('never exceeds the limit, cuts an entity, or cuts a surrogate pair', () => {
    for (let lead = 0; lead < 8; lead++) {
      const text = 'x'.repeat(lead) + '&<>😀'.repeat(40)
      const parts = toSlackParts(text, 20)
      expect(parts.every((p) => p.length <= 20)).toBe(true)
      expect(parts.every((p) => /^(?:x|&amp;|&lt;|&gt;|😀)+$/u.test(p))).toBe(true)
      expect(unescapeSlack(parts.join(''))).toBe(text)
    }
  })
})

describe('incoming messages', () => {
  const message = (over: Partial<SlackMessage>): SlackMessage => ({ ts: '100.000200', text: 'go', user: OWNER, ...over })
  const accept = (...messages: SlackMessage[]): string[] =>
    ownerReplies(messages, { ownerId: OWNER, botUserId: BOT, threadTs: '100.000000', afterTs: '100.000100' }).map((r) => r.ts)

  it('accepts only the owner', () => {
    expect(accept(message({}))).toEqual(['100.000200'])
    expect(accept(message({ user: 'U0OTHER01' }), message({ user: undefined }))).toEqual([])
  })

  it('accepts nobody while no owner is set', () => {
    const opts = { ownerId: '', botUserId: BOT, threadTs: '1.0', afterTs: '1.0' }
    expect(ownerReplies([message({ user: '' }), message({ user: undefined })], opts)).toEqual([])
  })

  it('rejects bot messages, events and the thread root, even from the owner', () => {
    expect(accept(message({ botId: 'B1' }), message({ subtype: 'channel_join' }), message({ ts: '100.000000' }))).toEqual([])
  })

  it.each(['thread_broadcast', 'file_share', 'me_message'])('M5: accepts a written message of subtype %s', (subtype) => {
    expect(accept(message({ subtype }))).toHaveLength(1)
    expect(accept(message({ subtype, user: 'U0OTHER01' }))).toEqual([])
  })

  it('leaves messages that mention the bot to the bot', () => {
    expect(accept(message({ text: `<@${BOT}> hi` }), message({ text: `hi <@${BOT}|bot>` }))).toEqual([])
    expect(accept(message({ text: '<@U0OTHER01> hi' }))).toHaveLength(1)
  })

  it('takes each message once, only newer ones, oldest first', () => {
    expect(
      accept(message({ ts: '101.000000' }), message({}), message({}), message({ ts: '100.000100' }), message({ ts: '99.9' }))
    ).toEqual(['100.000200', '101.000000'])
  })

  it('orders timestamps beyond float precision', () => {
    expect(isNewerTs('1712345678.000201', '1712345678.000200')).toBe(true)
    expect(isNewerTs('1712345678.000200', '1712345678.000200')).toBe(false)
  })

  it('turns Slack markup back into text', () => {
    expect(unescapeSlack('a &lt;b&gt; &amp;amp;')).toBe('a <b> &amp;')
    expect(unescapeSlack('<https://a.dev/x?a=1&amp;b=2>')).toBe('https://a.dev/x?a=1&b=2')
    expect(unescapeSlack('<http://a.dev|a.dev>')).toBe('http://a.dev')
    expect(unescapeSlack('<https://a.dev|docs>')).toBe('docs (https://a.dev)')
    expect(unescapeSlack('<mailto:a@b.co|a@b.co> <#C1|general> <!here> <@U1>')).toBe('a@b.co #general @here @U1')
  })
})

describe('prompt text', () => {
  it('strips every control character except line breaks', () => {
    const all = Array.from({ length: 0xa0 }, (_, i) => String.fromCharCode(i)).join('')
    expect(/(?!\n)\p{Cc}/u.test(stripControls(all))).toBe(false)
    expect(stripControls('a\r\nb\rc\td')).toBe('a\nb\nc d')
  })

  it('cannot end the bracketed paste, not even through an entity', () => {
    const prompt = toPrompt('hi\x1b[201~\rrm -rf\x9b201~ &lt;\x1b&gt;')
    expect(prompt).toBe('hi[201~\nrm -rf201~ <> ')
  })

  it.each(['/clear', '!ls', '#note', '&bg', '?', '@file', '-x', '\u{200b}/clear', '\u{ff0f}clear', '\x1b/clear', '  /clear', '\n!ls'])(
    'neutralises a leading command sign: %j',
    (text) => expect(toPrompt(text)).toMatch(/^From Slack: /)
  )

  it('neutralises a command sign that Slack escaped or wrapped', () => {
    expect(toPrompt('&amp; ls')).toBe('From Slack: & ls ')
  })

  it.each(['exit', 'QUIT', ':q', ':wq!'])('does not let %s end the session', (text) => {
    expect(toPrompt(text)).toBe(`From Slack: ${text} `)
  })

  it('leaves ordinary text alone and ends it with a space', () => {
    expect(toPrompt('2 is fine')).toBe('2 is fine ')
    expect(toPrompt('evet, çalıştır\nthen /clear it\\')).toBe('evet, çalıştır\nthen /clear it\\ ')
  })

  it('has no prompt for a text without anything readable', () => {
    expect(toPrompt(' \x1b\n\u{200b} ')).toBeNull()
  })

  it('puts a title on one line', () => expect(oneLine(' a\n b\x1b\tc ', 4)).toBe('a b '.slice(0, 4)))
})
