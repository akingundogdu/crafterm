import type { SlackMessage, SlackReply } from './slack.types'

// Pure text rules of the Slack bridge: what may leave for Slack, which replies count, and
// what may be typed into a terminal.

// Slack asks for at most 4,000 characters per message.
export const SLACK_TEXT_MAX = 3800

// With &, < and > escaped, no text can form a mention, a channel link or a command.
export function escapeSlack(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Where to cut `text` so the first part has at most `max` characters: at a paragraph, line
// or word when one is near, and never inside an escaped entity or a surrogate pair.
function cutIndex(text: string, max: number): number {
  for (const separator of ['\n\n', '\n', ' ']) {
    const at = text.lastIndexOf(separator, max - 1)
    if (at > max / 2) return at
  }
  const entity = text.lastIndexOf('&', max - 1)
  if (entity > 0 && entity > max - 5 && text.indexOf(';', entity) >= max) return entity
  const before = text.charCodeAt(max - 1)
  return before >= 0xd800 && before <= 0xdbff ? max - 1 : max
}

// Escaped message texts, in order, each within Slack's limit.
export function toSlackParts(text: string, max = SLACK_TEXT_MAX): string[] {
  const parts: string[] = []
  let rest = escapeSlack(text.trim())
  while (rest.length > max) {
    const cut = cutIndex(rest, max)
    parts.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest) parts.push(rest)
  return parts
}

// Slack's message text back to what the user typed: links, mentions and entities.
export function unescapeSlack(text: string): string {
  return text
    .replace(/<([^<>|]*)(?:\|([^<>]*))?>/g, (_all, target: string, label: string | undefined) => {
      if (target.startsWith('@')) return label ? `@${label}` : target
      if (target.startsWith('#')) return label ? `#${label}` : target
      if (target.startsWith('!')) return label || `@${target.slice(1)}`
      const address = target.replace(/^mailto:/, '')
      if (!label || label === target || label === address) return address
      return target.replace(/^https?:\/\//, '') === label ? target : `${label} (${target})`
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

// Slack timestamps ("1712345678.000200") order by seconds, then by the six-digit counter.
export function isNewerTs(ts: string, than: string): boolean {
  const [seconds, counter = ''] = ts.split('.')
  const [otherSeconds, otherCounter = ''] = than.split('.')
  if (Number(seconds) !== Number(otherSeconds)) return Number(seconds) > Number(otherSeconds)
  return counter.padEnd(6, '0') > otherCounter.padEnd(6, '0')
}

// Messages a member writes: plain, also sent to the channel, with a file, or with "/me". The
// other subtypes are events, such as somebody joining.
const WRITTEN_SUBTYPES = ['thread_broadcast', 'file_share', 'me_message']

// The owner's new replies among a thread's messages, oldest first. Anything from a bot, from
// another member, or addressed to the bot itself is not for the session.
export function ownerReplies(
  messages: SlackMessage[],
  opts: { ownerId: string; botUserId: string; threadTs: string; afterTs: string }
): SlackReply[] {
  const { ownerId, botUserId, threadTs, afterTs } = opts
  const seen = new Set<string>()
  const out: SlackReply[] = []
  for (const { ts, text, user, botId, subtype, hasFile } of messages) {
    if (!ownerId || user !== ownerId || botId) continue
    if (subtype && !WRITTEN_SUBTYPES.includes(subtype)) continue
    if (ts === threadTs || !isNewerTs(ts, afterTs) || seen.has(ts)) continue
    if (text.includes(`<@${botUserId}>`) || text.includes(`<@${botUserId}|`)) continue
    seen.add(ts)
    out.push({ ts, user, text, hasFile })
  }
  return out.sort((a, b) => (isNewerTs(a.ts, b.ts) ? 1 : -1))
}

// Plain text only: line breaks stay, a tab becomes a space, and every other control
// character goes. That covers ESC and the C1 set, so the text can neither carry a terminal
// sequence nor end the bracketed paste it is typed in.
export function stripControls(text: string): string {
  return text
    .replace(/\r\n?|[\u{2028}\u{2029}]/gu, '\n')
    .replace(/\t/g, ' ')
    .replace(/(?!\n)\p{Cc}/gu, '')
}

const EXIT_WORD = /^(?:exit|quit|:q!?|:wq!?)$/i

// The prompt typed for a Slack reply, or null when nothing readable is left. Claude Code
// reads a leading "/", "!", "#" or "&" as a command, and a lone "exit" ends the session. So
// only a text that starts with a letter or a digit goes in as it is; any other start gets a
// prefix, which also covers look-alikes and invisible characters in front of a "/". The
// trailing space keeps a final "\" from escaping Enter and closes an "@file" suggestion list.
export function toPrompt(slackText: string): string | null {
  const text = stripControls(unescapeSlack(slackText)).trim()
  if (!/[^\s\p{Cf}]/u.test(text)) return null
  const isPlain = /^[\p{L}\p{N}]/u.test(text) && !EXIT_WORD.test(text)
  return `${isPlain ? '' : 'From Slack: '}${text} `
}

// One printable line, for a terminal title shown in Slack.
export function oneLine(text: string, max: number): string {
  return stripControls(text).replace(/\s+/g, ' ').trim().slice(0, max)
}
