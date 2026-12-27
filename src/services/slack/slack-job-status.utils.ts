import { plain, saysNo, unquoted } from './slack-job-text.utils'

// Whether the owner's own words name the work status of the new session. Only a word for status
// right beside a configured title counts ("durumu Urgent olsun", "status: Testing", "open it in
// status Review"). The title alone is an ordinary word of the task.

export interface StatusTitle {
  id: string
  title: string
}

export type NamedStatus = { kind: 'named'; id: string } | { kind: 'unclear' } | { kind: 'none' }

const NONE: NamedStatus = { kind: 'none' }
const UNCLEAR: NamedStatus = { kind: 'unclear' }

const START = '(?<![\\p{L}\\p{N}_/#@-])'
const END = "(?:'\\p{L}{1,3})?(?![\\p{L}\\p{N}_/@-])"
const GAP = '[\\s*_]+'
// "status", "durumu", "statusu", "status'u", as plain() writes them.
const STATUS = "(?:status(?:'?u(?:nu)?)?|statu(?:su(?:nu)?)?|durum(?:u(?:nu)?)?)"
// "durumunda", "durumuna", "durumu", "statusunde", "status'te".
const STATUS_AFTER =
  "(?:durum(?:u(?:n[dt]?a|yla)?|[dt]a|a)|statu(?:su(?:n[dt]?e|yle)?|de|ye)|status(?:'?(?:u(?:n[dt]?[ae]|yl[ae])?|t[ae]|a|e))?)"
// What is asked of the session, so that "the status review screen" is about a screen.
const VERB =
  '(?:olsun|olarak|ol(?:ma)\\p{L}*|ac|acar|acin(?:iz)?|acil\\p{L}*|acsana|acabilir|acma\\p{L}*|basla\\p{L}*|yap|yapar|yapma\\p{L}*|koy\\p{L}*|cek|cekme\\p{L}*|al|alma\\p{L}*|calis\\p{L}*|ile|open|start|run|please|lutfen)'
const THEN = '(?=' + GAP + VERB + '(?![\\p{L}\\p{N}]))'
const LAST = '(?=[\\s*_]*(?:[.,;:!?\\n\\u{b6})]|$|(?:and|ve|then|sonra|with)(?![\\p{L}\\p{N}])))'
const PLACED = '(?:in|with|as|under|set|use)' + GAP + '(?:(?:the|its|a)' + GAP + ')?'

// A title may be written with other signs between its words.
function titlePattern(title: string): string {
  return (plain(title).match(/[\p{L}\p{N}]+/gu) ?? []).join('[^\\p{L}\\p{N}\\n]+')
}

function patterns(title: string): string[] {
  const named = title + END
  return [
    START + STATUS + '[*_]*\\s*[:=][\\s*_]*' + named,
    START + STATUS + GAP + named + THEN,
    START + PLACED + STATUS + GAP + named + LAST,
    '(?:^|[.,;!?\\n])[\\s*_]*' + STATUS + GAP + named + LAST,
    START + title + GAP + STATUS_AFTER + '(?![\\p{L}\\p{N}])' + THEN,
    START + PLACED + title + GAP + 'status(?![\\p{L}\\p{N}])' + LAST
  ]
}

const SENTENCE_PART = /[.,;!\n\u{b6}]|\s(?:ama|fakat|ancak|but)\s/u
const ASKS = /(?:^|\s)m[iu](?=\s|\?|$)/

// The part of the sentence around a match, without the match itself: a title such as "Not
// started" is no negation.
function around(text: string, from: number, to: number): string {
  const before = text.slice(0, from).split(SENTENCE_PART).at(-1) ?? ''
  const after = text.slice(to).split(SENTENCE_PART)[0]
  return before + ' ' + after
}

// The status one message names. Longer titles are looked for first and then taken out, so
// "Needs manual test" is not also "Test".
export function statusIn(message: string, statuses: StatusTitle[]): NamedStatus {
  let text = plain(unquoted(message))
  const titles = statuses
    .map(({ id, title }) => ({ id, pattern: titlePattern(title) }))
    .filter(({ pattern }) => pattern)
    .sort((a, b) => b.pattern.length - a.pattern.length)
  const seen = new Set<string>()
  const found = new Set<string>()
  for (const { id, pattern } of titles) {
    if (seen.has(pattern)) continue // the same title twice: the first one is meant
    seen.add(pattern)
    for (const form of patterns(pattern)) {
      for (let match = new RegExp(form, 'u').exec(text); match; match = new RegExp(form, 'u').exec(text)) {
        const end = match.index + match[0].length
        const rest = around(text, match.index, end)
        if (saysNo(rest) || ASKS.test(rest)) return UNCLEAR
        found.add(id)
        text = text.slice(0, match.index) + ' \u{b6} ' + text.slice(end)
      }
    }
  }
  if (found.size > 1) return UNCLEAR
  const [id] = found
  return id === undefined ? NONE : { kind: 'named', id }
}

// The status the owner names, by the newest of their messages that says anything about it.
export function namedStatus(newestFirst: string[], statuses: StatusTitle[]): NamedStatus {
  for (const message of newestFirst) {
    const status = statusIn(message, statuses)
    if (status.kind !== 'none') return status
  }
  return NONE
}
