import type { SlackFailureReason, SlackMessage } from './slack.types'

type Json = Record<string, unknown>

const API_ROOT = 'https://slack.com/api/'
const TIMEOUT_MS = 10_000
const DEFAULT_RETRY_MS = 30_000
const MESSAGE_EVENT = 'crafterm_message'
const POLL_PAGE_SIZE = 15
const SEARCH_PAGE_SIZE = 200
const MAX_PAGES = 50

const REASONS: Record<string, SlackFailureReason> = {
  invalid_auth: 'invalid_auth',
  not_authed: 'invalid_auth',
  token_revoked: 'invalid_auth',
  token_expired: 'invalid_auth',
  account_inactive: 'invalid_auth',
  missing_scope: 'missing_scope',
  not_allowed_token_type: 'missing_scope',
  not_in_channel: 'not_in_channel',
  channel_not_found: 'channel_not_found',
  is_archived: 'channel_archived',
  thread_not_found: 'thread_not_found',
  no_permission: 'restricted',
  restricted_action: 'restricted',
  restricted_action_read_only_channel: 'restricted',
  restricted_action_thread_only_channel: 'restricted',
  restricted_action_non_threadable_channel: 'restricted',
  restricted_action_thread_locked: 'restricted',
  ratelimited: 'rate_limited',
  rate_limited: 'rate_limited'
}

// A failed Slack call. It carries a finite reason and Slack's own error code only: the
// original error of a failed request can quote the request headers, and so the token.
export class SlackError extends Error {
  constructor(
    readonly reason: SlackFailureReason,
    readonly code: string = reason,
    readonly retryAfterMs = 0
  ) {
    super(`slack: ${code}`)
  }
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toMessage(value: unknown): SlackMessage | null {
  if (!isObject(value) || typeof value.ts !== 'string') return null
  const text = (key: string): string | undefined => {
    const field = value[key]
    return typeof field === 'string' ? field : undefined
  }
  const metadata = isObject(value.metadata) && value.metadata.event_type === MESSAGE_EVENT ? value.metadata : null
  const payload = metadata && isObject(metadata.event_payload) ? metadata.event_payload : null
  return {
    ts: value.ts,
    text: text('text') ?? '',
    user: text('user'),
    botId: text('bot_id'),
    subtype: text('subtype'),
    // Slack does not always give such a message its subtype.
    hasFile: text('subtype') === 'file_share' || (Array.isArray(value.files) && value.files.length > 0) || undefined,
    key: typeof payload?.key === 'string' ? payload.key : undefined
  }
}

// The three Slack Web API calls of the session bridge. The token is read per call and is
// only ever put in the Authorization header.
export class SlackApi {
  constructor(
    private readonly token: () => string | null,
    private readonly request: typeof fetch = (...args) => fetch(...args)
  ) {}

  async authTest(): Promise<{ userId: string }> {
    const body = await this.call('auth.test', {})
    if (typeof body.user_id !== 'string') throw new SlackError('slack_error', 'no_user_id')
    return { userId: body.user_id }
  }

  // Posts plain text: no markup, no mentions, no previews. `key` identifies the message, so
  // a post whose answer was lost can be found again with hasMessage.
  async post(channel: string, text: string, opts: { threadTs?: string; key: string }): Promise<string> {
    const body = await this.call('chat.postMessage', {
      channel,
      text,
      ...(opts.threadTs ? { thread_ts: opts.threadTs } : {}),
      mrkdwn: 'false',
      parse: 'none',
      link_names: 'false',
      unfurl_links: 'false',
      unfurl_media: 'false',
      metadata: JSON.stringify({ event_type: MESSAGE_EVENT, event_payload: { key: opts.key } })
    })
    if (typeof body.ts !== 'string') throw new SlackError('slack_error', 'no_ts')
    return body.ts
  }

  // The thread's messages after `oldest`. Every page is read before anything is returned, so
  // a failure half-way cannot make a message look handled.
  async replies(
    channel: string,
    threadTs: string,
    oldest: string,
    pageSize = POLL_PAGE_SIZE
  ): Promise<SlackMessage[]> {
    const out: SlackMessage[] = []
    let cursor = ''
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.call('conversations.replies', {
        channel,
        ts: threadTs,
        oldest,
        limit: String(pageSize),
        include_all_metadata: 'true',
        ...(cursor ? { cursor } : {})
      })
      for (const raw of Array.isArray(body.messages) ? body.messages : []) {
        const message = toMessage(raw)
        if (message) out.push(message)
      }
      const next = isObject(body.response_metadata) ? body.response_metadata.next_cursor : ''
      if (typeof next !== 'string' || !next) return out
      cursor = next
    }
    throw new SlackError('slack_error', 'too_many_pages')
  }

  async hasMessage(channel: string, threadTs: string, key: string): Promise<boolean> {
    return (await this.replies(channel, threadTs, threadTs, SEARCH_PAGE_SIZE)).some((m) => m.key === key)
  }

  // Checks the channel without posting: a channel the bot can read answers a question about
  // a thread that does not exist with thread_not_found.
  async checkChannel(channel: string): Promise<void> {
    try {
      await this.call('conversations.replies', { channel, ts: '1000000000.000000', limit: '1' })
    } catch (e) {
      if (!(e instanceof SlackError) || e.reason !== 'thread_not_found') throw e
    }
  }

  private async call(method: string, params: Record<string, string>): Promise<Json> {
    const token = this.token()
    if (!token) throw new SlackError('not_configured')
    let res: Response
    let body: unknown
    try {
      res = await this.request(API_ROOT + method, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      body = res.status === 429 || res.status >= 500 ? null : await res.json()
    } catch {
      throw new SlackError('network')
    }
    const retryAfter = Number(res.headers.get('retry-after')) * 1000 || DEFAULT_RETRY_MS
    if (res.status === 429) throw new SlackError('rate_limited', 'ratelimited', retryAfter)
    if (!isObject(body)) throw new SlackError('network')
    if (body.ok === true) return body
    const code = typeof body.error === 'string' && /^[a-z0-9_]{1,60}$/.test(body.error) ? body.error : 'unknown'
    const reason = REASONS[code] ?? 'slack_error'
    throw new SlackError(reason, code, reason === 'rate_limited' ? retryAfter : 0)
  }
}
