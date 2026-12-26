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

// Code, quoted lines, struck-out text, links and everything in quotes name something and ask for
// nothing. A quote that is never closed goes to the end. An apostrophe within a word is no quote.
const NOT_SAID = [
  /```[\s\S]*?(?:```|$)/g,
  /`[^`]*(?:`|$)/g,
  /^[ \t]*>>>[\s\S]*/gm,
  /^[ \t]*>.*$/gm,
  /~[^~]+~/g,
  /https?:\/\/\S+/gi,
  /"[^"]*(?:"|$)/g,
  /[\u{201c}\u{201e}\u{201f}][^\u{201c}\u{201d}]*(?:[\u{201c}\u{201d}]|$)/gu,
  /\u{ab}[^\u{bb}]*(?:\u{bb}|$)/gu,
  /\u{2039}[^\u{203a}]*(?:\u{203a}|$)/gu,
  /(?<![\p{L}\p{N}])['\u{2018}\u{201a}][\s\S]*?(?:['\u{2018}\u{2019}](?![\p{L}\p{N}])|$)/gu
]

export function unquoted(text: string): string {
  return NOT_SAID.reduce((rest, pattern) => rest.replace(pattern, GAP), text)
}

// The word itself, also with a Turkish ending ("crafterm'de"), but not as a part of a name such
// as "crafterm-logs", "#crafterm" or "crafterm.ts".
const CRAFTERM =
  /(?<![\p{L}\p{N}_@#/.-])crafterm(?:'?(?:y?[ei]|i?n|in|[dt]e(?:n|ki)?|[dt]a(?:n|ki)?|y?l[ea]))?(?![\p{L}\p{N}_/@'-]|\.[\p{L}\p{N}])/u

export const namesCrafterm = (text: string): boolean => CRAFTERM.test(plain(unquoted(text)))
