import { SlackError, type SlackApi } from './slack-api.service'
import { mergesBy } from './slack-job-merge.utils'
import { namesCrafterm } from './slack-job-text.utils'
import { branchFor, isPermalink, mentions, ownWords, referencesIn } from './slack-job.utils'
import { isNewerTs, oneLine } from './slack-text.utils'
import type { SlackFailureReason, SlackJob, SlackJobPointer, SlackJobReason, SlackJobSource, SlackSourceMessage } from './slack.types'

const SOURCE_MAX_AGE_S = 15 * 60
const CONTEXT_MAX = 8000
const TITLE_MAX = 60

// Slack's answers that will not change by asking again.
const UNREADABLE: SlackFailureReason[] = [
  'channel_not_found',
  'not_in_channel',
  'missing_scope',
  'thread_not_found',
  'channel_archived',
  'restricted'
]

// The value, or null when Slack does not let the bot have it. Anything else can pass: it throws.
async function readable<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read
  } catch (e) {
    if (e instanceof SlackError && UNREADABLE.includes(e.reason)) return null
    throw e
  }
}

const isWrittenBy = (message: SlackSourceMessage, ownerId: string): boolean =>
  message.user === ownerId && !message.isByApp && !message.subtype

// Slack may give the time of an edit in whole seconds, so the same second counts as later.
const isEditedAfter = ({ editedTs }: SlackSourceMessage, ts: string): boolean =>
  editedTs !== undefined && !(Math.floor(Number(editedTs)) < Math.floor(Number(ts)))

export interface SlackJobReader {
  jobTs: string
  ownerId: string
  botUserId: string
}

// A message that the owner wrote themselves shortly before the job, or why it does not count.
async function readOwn(
  api: SlackApi,
  { channel, ts, threadTs }: SlackJobSource,
  { jobTs, ownerId }: SlackJobReader
): Promise<SlackSourceMessage | SlackJobReason> {
  const message = await readable(api.message(channel, ts, threadTs))
  if (!message || message.ts !== ts || (message.threadTs ?? ts) !== (threadTs ?? ts)) return 'source_unreadable'
  if (!isWrittenBy(message, ownerId)) return 'not_owner'
  if (isEditedAfter(message, jobTs)) return 'source_unreadable'
  if (!isNewerTs(jobTs, ts) || Number(jobTs) - Number(ts) > SOURCE_MAX_AGE_S) return 'expired'
  return message
}

// Where the confirming message stands: in the thread of the source, which may be its first message.
const confirmSource = ({ source, confirmTs }: SlackJobPointer): SlackJobSource | null =>
  confirmTs === null ? null : { channel: source.channel, ts: confirmTs, threadTs: source.threadTs ?? source.ts }

// The owner's messages a job uses up: none of them can start another one.
export function sourceKeysOf(pointer: SlackJobPointer): string[] {
  const confirm = confirmSource(pointer)
  return [pointer.source, ...(confirm ? [confirm] : [])].map(({ channel, ts }) => `${channel}/${ts}`)
}

// Turns a pointer into a job by reading the owner's messages in Slack. Everything Claude is told
// comes from here: the text of that message and of the confirming one, the owner's other messages
// in the thread before and after it, and of everybody else only keys of our own projects. The
// pointer adds the key of the task's ticket.
export async function readJob(api: SlackApi, pointer: SlackJobPointer, reader: SlackJobReader): Promise<SlackJob | SlackJobReason> {
  const { jobTs, ownerId, botUserId } = reader
  const { channel, ts } = pointer.source
  const message = await readOwn(api, pointer.source, reader)
  if (typeof message === 'string') return message
  // A direct conversation the bot can read is one with the bot.
  const isForBot = ({ text }: SlackSourceMessage): boolean => channel.startsWith('D') || mentions(text, botUserId)
  const request = ownWords(message.text, botUserId)
  if (!isForBot(message) || !request) return 'malformed'

  const confirmAt = confirmSource(pointer)
  // Without the word, every question to the bot could be turned into work on this Mac. A second
  // message is for that case only: the bot must not choose one freely.
  if (namesCrafterm(request) === (confirmAt !== null)) return 'malformed'
  if (confirmAt && !isNewerTs(confirmAt.ts, ts)) return 'malformed'
  const confirm = confirmAt && (await readOwn(api, confirmAt, reader))
  if (typeof confirm === 'string') return confirm
  const confirmation = confirm && { text: confirm.text, request: ownWords(confirm.text, botUserId) }
  if (confirm && !(isForBot(confirm) && namesCrafterm(confirmation?.request ?? ''))) return 'malformed'

  const thread = await readable(api.thread(channel, threadOf(pointer)))
  if (confirmAt) {
    if (!thread) return 'source_unreadable'
    // A yes belongs to what the owner wrote right before it, and not to an older task.
    const isBetween = (m: SlackSourceMessage): boolean => m.user === ownerId && isNewerTs(m.ts, ts) && isNewerTs(confirmAt.ts, m.ts)
    if (thread.some(isBetween)) return 'malformed'
  }
  const others = (thread ?? []).filter((m) => m.ts !== ts && m.ts !== confirmAt?.ts && isNewerTs(jobTs, m.ts))
  const own = others.filter((m) => isWrittenBy(m, ownerId))
  const wordsOf = (messages: SlackSourceMessage[]): string[] => newest(messages.map((m) => ownWords(m.text, botUserId)))
  const asksToMerge = mergesBy(request, confirmation && confirmation.request)
  const permalink = await readable(api.permalink(channel, ts))
  return {
    ...pointer,
    ownerId,
    sourceText: message.text,
    request,
    confirmation,
    title: oneLine(request, TITLE_MAX),
    branch: branchFor(request),
    merges: asksToMerge && !(await hasWrittenSince(api, pointer, reader, thread)),
    ownerContext: wordsOf(own.filter((m) => !isNewerTs(m.ts, ts))),
    ownerLater: wordsOf(own.filter((m) => isNewerTs(m.ts, ts))),
    references: referencesIn(others.flatMap((m) => m.texts), pointer.ticket),
    permalink: permalink && isPermalink(permalink) ? permalink : null
  }
}

// The thread of the source, which may be its first message.
const threadOf = ({ source }: SlackJobPointer): string => source.threadTs ?? source.ts

// Whether the owner wrote anything to the bot after the request, whatever it says: in its thread,
// and for a request outside of a thread also in the conversation itself. What cannot be read may
// hold such a message.
async function hasWrittenSince(
  api: SlackApi,
  { source, confirmTs }: SlackJobPointer,
  { ownerId, botUserId }: SlackJobReader,
  thread: SlackSourceMessage[] | null
): Promise<boolean> {
  const { channel, ts, threadTs } = source
  const isLater = (m: SlackSourceMessage): boolean => m.user === ownerId && m.ts !== confirmTs && isNewerTs(m.ts, ts)
  if (!thread || thread.some(isLater)) return true
  if (threadTs !== null && threadTs !== ts) return false
  const conversation = await readable(api.conversation(channel, ts))
  return !conversation || conversation.some((m) => isLater(m) && (channel.startsWith('D') || mentions(m.text, botUserId)))
}

// Whether the job may still merge by what the owner has written until now.
export async function mayStillMerge(api: SlackApi, job: SlackJob, reader: SlackJobReader): Promise<boolean> {
  if (!job.merges) return false
  const thread = await readable(api.thread(job.source.channel, threadOf(job)))
  return !(await hasWrittenSince(api, job, reader, thread))
}

// Whether the owner's messages still stand there as they were read. Deleting or editing one is
// how the owner takes a job back.
export async function isUnchanged(api: SlackApi, job: SlackJob, reader: SlackJobReader): Promise<boolean> {
  const isSame = async (source: SlackJobSource, text: string): Promise<boolean> => {
    const message = await readOwn(api, source, reader)
    return typeof message !== 'string' && message.text === text
  }
  const confirmAt = confirmSource(job)
  if (confirmAt && !(await isSame(confirmAt, job.confirmation?.text ?? ''))) return false
  return isSame(job.source, job.sourceText)
}

// The last texts that fit, oldest first.
function newest(texts: string[]): string[] {
  const out: string[] = []
  let left = CONTEXT_MAX
  for (const text of texts.filter(Boolean).reverse()) {
    left -= text.length
    if (left < 0) break
    out.unshift(text)
  }
  return out
}
