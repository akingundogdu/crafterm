// How an owner's message for a job is read: which of its words are their own request, and
// whether they name Crafterm.

// Stands where something was taken out, so that the words around it do not become neighbours.
const GAP = ' \u{b6} '

// Lower case without accents, so that "DEĞİL", "değil" and "degil" are one word.
export function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .toLowerCase()
    .replace(/\u{131}/gu, 'i')
    .replace(/[\u{2018}\u{2019}\u{2bc}\u{b4}\u{2032}]/gu, "'")
}

// "duzeltirmisin" is "duzeltir misin": many people write the question word of a request together
// with its verb. Takes a text as plain() writes it.
export function withQuestionWordsApart(text: string): string {
  return text.replace(/(?<!\p{L})(\p{L}*[aeiou]r)(m[iu]s(?:in(?:iz)?|un(?:uz)?))(?!\p{L})/gu, '$1 $2')
}

// Quotes of any kind, each up to its own closing sign, so that one within another ends nothing.
// One that is never closed goes to the end. An apostrophe within a word is no quote.
const QUOTES = new RegExp(
  [
    '"[^"]*(?:"|$)',
    '[\u{201c}\u{201d}\u{201f}][^\u{201d}]*(?:\u{201d}|$)',
    '\u{201e}[^\u{201c}\u{201d}]*(?:[\u{201c}\u{201d}]|$)',
    '\u{ab}[^\u{bb}]*(?:\u{bb}|$)',
    '\u{bb}[^\u{ab}]*(?:\u{ab}|$)',
    '\u{2039}[^\u{203a}]*(?:\u{203a}|$)',
    '\u{203a}[^\u{2039}]*(?:\u{2039}|$)',
    '\u{300c}[^\u{300d}]*(?:\u{300d}|$)',
    '\u{300e}[^\u{300f}]*(?:\u{300f}|$)',
    '\u{300a}[^\u{300b}]*(?:\u{300b}|$)',
    '\u{3008}[^\u{3009}]*(?:\u{3009}|$)',
    '\u{301d}[^\u{301e}\u{301f}]*(?:[\u{301e}\u{301f}]|$)',
    '\u{275d}[^\u{275e}]*(?:\u{275e}|$)',
    '\u{275b}[^\u{275c}]*(?:\u{275c}|$)',
    '\u{ff02}[^\u{ff02}]*(?:\u{ff02}|$)',
    "(?<![\\p{L}\\p{N}])['\u{2018}\u{201a}][\\s\\S]*?(?:['\u{2018}\u{2019}](?![\\p{L}\\p{N}])|$)"
  ].join('|'),
  'gu'
)

// Code, quoted lines, struck-out text, links and everything in quotes name something and ask for
// nothing. A quoted line may stand in a list, after a bullet or a number.
const NOT_SAID = [
  /```[\s\S]*?(?:```|$)/g,
  /`[^`]*(?:`|$)/g,
  /^(?:[^\p{L}\p{N}\n>]|\d+[.)])*>>>[\s\S]*/gmu,
  /^(?:[^\p{L}\p{N}\n>]|\d+[.)])*>.*$/gmu,
  /~[^~]+~/g,
  /https?:\/\/\S+/gi,
  QUOTES
]

export function unquoted(text: string): string {
  return NOT_SAID.reduce((rest, pattern) => rest.replace(pattern, GAP), text)
}

// The word itself, also with a Turkish ending ("crafterm'de"), but not as a part of a name such
// as "crafterm-logs", "#crafterm" or "crafterm.ts".
const CRAFTERM =
  /(?<![\p{L}\p{N}_@#/.-])crafterm(?:'?(?:y?[ei]|i?n|in|[dt]e(?:n|ki)?|[dt]a(?:n|ki)?|y?l[ea]))?(?![\p{L}\p{N}_/@'-]|\.[\p{L}\p{N}])/u

const NEGATIVE = new Set(
  (
    'not no dont don never without cannot cant wont doesnt didnt isnt shouldnt mustnt instead except ' +
    'degil yok yerine haric olmaz hayir asla sakin istemiyorum istemem gerekmez gerekmiyor'
  ).split(' ')
)
// "yapmaz", "yapmayin", "yapmasin", "yapmadan", "yapmadi", "yapmayacak", "yapmiyor".
const TURKISH_NEGATIVE =
  /m(?:[ae](?:z|yin(?:iz)?|sin(?:l[ae]r)?|d[ae]n|di\p{L}{0,3}|mis\p{L}{0,3}|yelim|yalim|yecek\p{L}*|yacak\p{L}*)|[iu]yor\p{L}*)$/u
// "yapma" at the end of a part, and the English words that only look like it.
const TURKISH_DONT = /(?<=\p{L}{2})m[ae]$| et m[ae]$/u
const ENGLISH_END = /(?:^| )(?:\p{L}*time|name|theme|home|game|same|some|come|resume|frame|volume|scheme|schema|welcome|chrome)$/u
const ASKING = /(?:^| )(?:m[iu](?:sin|sun|yiz|yuz|yim|yum|dir|dur)?|nedir|neden|nasil|kac|ne zaman|ne kadar)(?: |$)|^(?:what|whats|why|how|who|where|does|did|is|are)(?: |$)/

// The usual way to ask for work: "crafterm'de düzeltir misin?", "can you fix this in crafterm?".
const POLITE_TURKISH = /\p{L}r m[iu]s[iu]n(?:[iu]z)?(?: (?:lutfen|acaba))?$/u
const POLITE_ENGLISH = /^(?:(?:hey|hi|please|so|and) )?(?:can|could|would|will) you (?=\p{L})/u
// Asking for an answer, or which of two places to take, is no request for work.
const ASKS_TO_KNOW = /(?:^| )(?:explain|tell|say|see|know|remember|anlat\p{L}*|acikla\p{L}*|soyle\p{L}*|bilir|gorur|hatirla\p{L}*|or|yoksa|veya)(?: |$)/u
const IN_CRAFTERM = /(?:^| )(?:in crafterm|crafterm[dt][ea])(?: |$)/

// Whether the owner names Crafterm as the place for the work: in a part of a sentence that
// neither says no ("crafterm'de yapma") nor stands in a question, unless that is a polite request.
export function namesCrafterm(text: string): boolean {
  const sentences = withQuestionWordsApart(plain(unquoted(text))).match(/[^.!?;\n]+(?:\.(?=\p{L})[^.!?;\n]+)*[.!?;\n]*/gu) ?? []
  return sentences.some((sentence) => {
    const parts = sentence
      .split(/[,:]|(?<= )(?:ama|fakat|ancak|but|ve)(?= )|(?<= )and(?= (?:don'?t|do not|never|not) )/u)
      .filter((part) => /\p{L}/u.test(part))
    // The question mark belongs to the last part.
    if (sentence.includes('?') && !isPoliteRequest(wordsOf(parts[parts.length - 1] ?? ''))) return false
    return parts.some((part) => CRAFTERM.test(part) && !isNoOrQuestion(wordsOf(part)))
  })
}

const wordsOf = (part: string): string =>
  part
    .replace(/(\p{L})'(?=\p{L})/gu, '$1')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

function isNo(own: string): boolean {
  const isNegated = own.split(' ').some((word) => NEGATIVE.has(word) || TURKISH_NEGATIVE.test(word))
  return isNegated || (TURKISH_DONT.test(own) && !ENGLISH_END.test(own))
}

// Whether a part of a sentence, as plain() writes it, says no.
export const saysNo = (part: string): boolean => isNo(wordsOf(part))

const isPoliteRequest = (own: string): boolean =>
  (POLITE_TURKISH.test(own) || POLITE_ENGLISH.test(own)) && !ASKS_TO_KNOW.test(own)

function isNoOrQuestion(own: string): boolean {
  if (isNo(own)) return true
  if (!isPoliteRequest(own)) return ASKING.test(own)
  return !IN_CRAFTERM.test(own) || ASKING.test(own.replace(POLITE_TURKISH, '').replace(POLITE_ENGLISH, ''))
}
