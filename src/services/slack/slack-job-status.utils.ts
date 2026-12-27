import { isDoneTitle } from '@models/done-status'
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
// What is asked of the session, so that "the status review screen" is about a screen. Only whole
// forms that ask: "acilan" and "yapilacak" describe something else.
const NOT_TO = '(?:ac|baslat|calistir|yap|koy|cek|al|ayarla|isaretle)m[ae](?:yin(?:iz)?|sin|z)?|olmasin'
const OPEN =
  '(?:ac(?:in(?:iz)?|sana|ar|abilir|ilsin)?|basla(?:sin|t(?:in(?:iz)?|sana|ir|abilir|ilsin)?)|calistir(?:in(?:iz)?|sana|ir|abilir|ilsin)?)'
// These also name things ("the button Review durumuna al"), so they count only where a part of the
// sentence ends.
const PUT =
  "(?:yap(?:ar)?|koy(?:ar)?|cek(?:er)?|al(?:ir)?|ayarla(?:r)?|isaretle(?:r)?)(?=[ *_]*(?:[^\\p{L}\\p{N} *_'/-]|$|(?:and|ve|then|sonra|ama|but|please|lutfen|m[iu]s[iu]n(?:iz)?)(?![\\p{L}\\p{N}])))"
const VERB =
  '(?:olsun(?!' + GAP + 'diye)|' + OPEN + '|(?:olarak|ile)' + GAP + '(?:' + OPEN + '|' + NOT_TO + '|' + PUT + ')|' + NOT_TO +
  '|' + PUT + '|please|lutfen)'
const THEN = '(?=' + GAP + VERB + '(?![\\p{L}\\p{N}]))'
const STOP = '[\\s*_]*(?:[.,;:!?\\n\\u{b6})]|$)'
const LAST = '(?=' + STOP + '|[\\s*_]*(?:and|ve|then|sonra|with)(?![\\p{L}\\p{N}]))'
// "open it in status X", where a part of the sentence starts and the session is what is opened:
// "users open tickets in status X" and "start page with status X" are parts of the task.
const ASKED =
  "(?<=(?:^|[^\\p{L}\\p{N}\\s*_'/#@-]|\\n|(?<![\\p{L}\\p{N}])(?:and|then|ve|sonra|but|also|please|lutfen|you|crafterm|not|don'?t|never))[\\s*_]*)"
const SESSION =
  '(?:' + GAP + '(?:it|this|that|(?:(?:a|the|this|new)' + GAP + '){0,3}(?:session|terminal|tab|task|job|work|one)))?'
const OPENED =
  ASKED + '(?:open|start|run|launch|put)' + SESSION + '(?:' + GAP + '(?:directly|now|in' + GAP + 'crafterm))?' +
  GAP + '(?:in|with|as|at|under)' + GAP
const SET = '(?:set|use)' + GAP
const THE = '(?:(?:the|its|a)' + GAP + ')?'

// A title may be written with other signs between its words.
function titlePattern(title: string): string {
  return (plain(title).match(/[\p{L}\p{N}]+/gu) ?? []).join('[^\\p{L}\\p{N}\\n]+')
}

function patterns(title: string): string[] {
  const named = title + END
  return [
    START + STATUS + '[*_]*\\s*[:=][\\s*_]*' + named,
    START + STATUS + GAP + named + THEN,
    START + OPENED + THE + STATUS + GAP + named + LAST,
    START + SET + THE + STATUS + GAP + named + '(?=' + STOP + ')',
    '(?:^|[.,;!?\\n])[\\s*_]*' + STATUS + GAP + named + LAST,
    START + title + GAP + STATUS_AFTER + '(?![\\p{L}\\p{N}])' + THEN,
    START + OPENED + THE + title + GAP + 'status(?![\\p{L}\\p{N}])' + LAST,
    START + SET + THE + title + GAP + 'status(?![\\p{L}\\p{N}])(?=' + STOP + ')'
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

// The patterns below try every place of the text, so long runs of white space or of the signs for
// bold text would take very long. Of a long message only the start and the end are read, after
// everything quoted was taken out: a cut could go through a quote.
const TEXT_MAX = 4_000

function readable(message: string): string {
  const text = plain(unquoted(message))
    .replace(/\s+/g, (space) => (space.includes('\n') ? '\n' : ' '))
    .replace(/([*_])[*_]+/g, '$1')
  if (text.length <= TEXT_MAX) return text
  return text.slice(0, TEXT_MAX / 2) + ' \u{b6} ' + text.slice(-TEXT_MAX / 2)
}

// The status one message names. A new job is never finished, so the status for finished work
// counts as unclear. Longer titles are looked for first and then taken out, so
// "Needs manual test" is not also "Test".
export function statusIn(message: string, statuses: StatusTitle[]): NamedStatus {
  let text = readable(message)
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
  if (found.size > 1 || statuses.some((s) => found.has(s.id) && isDoneTitle(s.title))) return UNCLEAR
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
