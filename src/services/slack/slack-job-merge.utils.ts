import { plain, unquoted } from './slack-job-text.utils'

// Whether the owner's own words ask for a merge. A wrong "yes" ships to production and a wrong
// "no" costs one more message. So the request has to stand at the very end of the message, right
// after a word that leads to it, and any doubt anywhere in the message means no. Only a negation
// that describes the problem ("the login doesn't work, fix it and ship it") is no doubt.

// Turkish and English, as plain() writes them.
const DOUBTS = new Set(
  (
    // negations that tell what not to do
    'dont don t nor none neither without shouldnt mustnt me ma etme yapma birakma hayir asla sakin ' +
    'istemiyorum istemem gerekmez gerekmiyor olmaz haric ' +
    'allowed frozen ' +
    // conditions, times, waiting and second thoughts
    'if when whenever after only soon provided providing assuming sadece yalniz yalnizca ' +
    'tonight week monday tuesday wednesday thursday friday saturday sunday ' +
    'aksam sabah hafta haftaya pazartesi sali carsamba persembe cuma cumartesi pazar ' +
    'unless until wait hold before instead skip avoid later tomorrow maybe perhaps or eger sayet ise bekle beklesin ' +
    'once yarin belki veya yoksa mi mu misin musun miyiz cancel iptal vazgectim scratch draft taslak ' +
    // somebody else's words or work
    'say said says told wrote asks asked answered dedi diyor demis yazdi yazmis yaziyor soyledi soyluyor diye other another diger baska onceki ' +
    // the owner wants to look or be asked first
    'i im ill ive my ben benim check ask tell look see sor sorun bak'
  ).split(' ')
)
const LOOKS_FIRST = /^(?:onay|incele|gozden|bak(?:ay|ar|ac|sin|in|ti)|kontrol|sor(?:ar|sa|up|ma)|haber|review|approv|confirm)/
// "etmeden", "etmesin", "etmeyecek".
const TURKISH_FORBIDS = /m[ae](?:yin(?:iz)?|sin(?:l[ae]r)?|d[ae]n|yelim|yalim|yecek|yacak)$/
// Negations that can also describe a problem, such as "calismadi" and "calismiyor".
const DESCRIBES = new Set('not no never cannot cant wont doesnt didnt isnt arent wasnt werent hasnt havent wouldnt couldnt degil yok'.split(' '))
const TURKISH_DESCRIBES = /m(?:[ae](?:z|di\p{L}{0,3}|mis\p{L}{0,3})|[iu]yor\p{L}*)$/u
// They do not when they forbid ("do not", "no tricks")...
const FORBIDS = /^ ?(?:not|no|never)(?: |$)|(?:^| )(?:do|must|should|shall|may|to) (?:not|never)(?: |$)/
// ...or are about merging, or about work that is not ready for it.
const SHIPPING = /^(?:ship|merg|releas|deploy|publish|yayin|canliya|pull$)/
const ABOUT_MERGING =
  /^(?:ship|merg|releas|deploy|publish|yayin|canli|pull|hazir|bitme|tamamlan)|^(?:live|main|prod(?:a|da|uction)?|pr|ready|done|finished)$/
// "gecerse", "gecince", "gectiginde", and "demodan sonra".
const TURKISH_CONDITION = /(?:(?:[rz]s|ys)[ae]|[iu]nc[ae]|[dt][iu]g[iu]\p{L}*d[ae])$/u
const TURKISH_AFTER = /\p{L}[dt][ae]n sonra(?!\p{L})/u
const FORBIDDEN = /(?<!\p{L})(?:yasak|forbid|prohibit|izin (?:yok|verm|alm|cikm))/u
// "Ali: ..." and "the bot answered: ..." pass on what somebody else wrote.
const PASSED_ON = /(?<!^crafterm\p{L}{0,4}):(?=\s|$)/u
// "explain how to fix it and ship it" asks for something else than fixing and shipping.
const WITHIN = /(?<!\p{L})to (?:\p{L}+ ){1,4}(?:and|then) (?:ship|merge)/u
// The request is for the work of this job, not for a branch that exists already.
const BRANCH = /(?<!\p{L})branch|(?:^|\s)(?:feat|feature|fix|bugfix|hotfix|chore|refactor|docs|test|release|origin)\/[\p{L}\p{N}]/u
const ENGLISH_ALL_THE_SAME = new Set(['course', 'reverse'])
// "dokunma" at the end of a clause; before another word it is a noun, as in "odeme hatasi".
const TURKISH_DONT = /\p{L}{2}m[ae](?=\s*(?:[,.;!\n]|$)|\s+(?:ama|ve|fakat|sadece)\s)/u
// "Ali, ..." talks to somebody else.
const ADDRESSED = /(?:^|[.!\n])\s*(\p{L}+),/gu
const NOBODY = new Set('tamam ok okay evet yes please lutfen hey selam merhaba also then sonra simdi now bitince duzelt coz hallet yap'.split(' '))
// A pull request may only be opened here. Any other mention may mean one that exists already.
const OPENING = /(?:open|create) (?:a|the) (?:pr|pull request)\b|\bpri? (?:ac|olustur)\p{L}*/gu
const PULL_REQUEST = /(?<![\p{L}\p{N}])(?:pr(?:s|i|a|in|ini|de|den|lar\p{L}*)?|pull requests?)(?![\p{L}\p{N}])/u
const NUMBERED = /#\d|\/pull\/\d/

const READY = "when (?:it is |its )?(?:ready|done|finished)|hazir (?:olunca|oldugunda)|bitince|bitirince"
const TASK = 'duzelt|coz|hallet|yap|fix it|do it'
const POLITE = 'lutfen|please|thanks|thank you|tesekkurler|tesekkur ederim'
// "bitince" is about the task only when nothing before it says what has to end.
const REQUEST = new RegExp(
  `(?:^\\s*|[.!;]\\s+|(?:^|[\\s,])(?:ve|and|then|sonra|crafterm\\p{L}{0,4}|${TASK}),? |(?:^|[.!;,]\\s*|\\s(?:ve|and|then|sonra|${TASK}) )(?:${READY}),? )` +
    `(?:(?:please|lutfen|then|sonra) )*(?:(?:ship|merge) (?:it|this|et|edin)|(?:ship|merge)le)(?: (?:${READY}))?(?:,? (?:${POLITE}))?(?:\\.|!+)?\\s*$`,
  'u'
)

// The message as it is judged: only what it says itself, with each word in one piece.
function said(text: string): string {
  return plain(unquoted(text))
    .replace(/(\p{L})'(?=\p{L})/gu, '$1')
    .replace(/[*_]/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .trim()
}

// Whether a negation counts: always in the sentence part of the request, which is the last one,
// and in the others unless it only describes the problem.
function isNegated(text: string): boolean {
  const parts = text
    .replace(new RegExp(`,? (?:${POLITE})[.!]*$`), '')
    .split(/[,.;:!\n]/)
    .filter((part) => part.trim())
  return parts.some((part, i) => {
    const words = part.match(/[\p{L}\p{N}]+/gu) ?? []
    if (!words.some((word) => DESCRIBES.has(word) || TURKISH_DESCRIBES.test(word))) return false
    return i === parts.length - 1 || FORBIDS.test(part) || words.some((word) => ABOUT_MERGING.test(word))
  })
}

function isDoubtful(text: string): boolean {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? []
  const isDoubt = (word: string): boolean =>
    DOUBTS.has(word) ||
    LOOKS_FIRST.test(word) ||
    TURKISH_FORBIDS.test(word) ||
    (TURKISH_CONDITION.test(word) && !ENGLISH_ALL_THE_SAME.has(word))
  const isAddressed = [...text.matchAll(ADDRESSED)].some(([, name]) => !NOBODY.has(name) && !name.startsWith('crafterm'))
  return (
    /[?@]/.test(text) ||
    isAddressed ||
    words.some(isDoubt) ||
    TURKISH_DONT.test(text) ||
    [TURKISH_AFTER, FORBIDDEN, PASSED_ON, WITHIN, BRANCH].some((pattern) => pattern.test(text)) ||
    isNegated(text) ||
    PULL_REQUEST.test(text.replace(OPENING, ' '))
  )
}

// "The merged row" is a thing; any other word for a merge beside the request is a second opinion.
const MERGED_THING = /(?<!\p{L})(?:the|a) (?:merged|shipped) \p{L}+/gu
const MERGE_WORDS = /(?<!\p{L})(?:ship|merg)/gu

export function asksToMerge(text: string): boolean {
  const own = said(text)
  if (!REQUEST.test(own) || NUMBERED.test(text)) return false
  if ((own.replace(MERGED_THING, ' ').match(MERGE_WORDS) ?? []).length !== 1) return false
  // The only time a request may name is the end of the work itself.
  return !isDoubtful(own.replace(REQUEST, (request) => request.replace(new RegExp(READY), ' ')))
}

const STOPS = new Set(
  (
    'stop wait hold pause cancel abort revert undo scratch later first before until unless dont no nope never look check see ask show ' +
    'dur durun durdur bekle beklesin birak birakma iptal vazgec vazgectim once hayir yapma etme sakin asla olmaz istemiyorum goster bak sor'
  ).split(' ')
)

// Whether a later message of the owner speaks about a merge or a pull request at all, or wants to
// wait, stop or look first. Then the earlier request to merge no longer stands. Quotes count too.
export function takesMergeBack(text: string): boolean {
  const own = plain(text).replace(/(\p{L})'(?=\p{L})/gu, '$1')
  const words = own.match(/[\p{L}\p{N}]+/gu) ?? []
  return PULL_REQUEST.test(own) || words.some((word) => STOPS.has(word) || LOOKS_FIRST.test(word) || SHIPPING.test(word))
}

// The owner may have sent the task to Crafterm with a second message. What that one says about a
// merge counts, because it is the later one.
export function mergesBy(request: string, confirmation: string | null): boolean {
  if (confirmation === null) return asksToMerge(request)
  if (asksToMerge(confirmation)) return true
  const own = said(confirmation)
  return !/ship|merge/.test(own) && !isDoubtful(own) && asksToMerge(request)
}
