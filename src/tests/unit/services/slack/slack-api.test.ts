import { describe, it, expect } from 'vitest'
import { SlackApi, SlackError } from '@services/slack/slack-api.service'
import { FakeSlack, TOKEN } from './fake-slack'

const CHANNEL = 'C0123456789'

function setup(token: string | null = TOKEN): { slack: FakeSlack; api: SlackApi } {
  const slack = new FakeSlack()
  return { slack, api: new SlackApi(() => token, slack.fetch) }
}

async function failure(run: Promise<unknown>): Promise<SlackError> {
  const error = await run.then(
    () => null,
    (e: unknown) => e
  )
  if (!(error instanceof SlackError)) throw new Error('expected a SlackError')
  return error
}

describe('SlackApi', () => {
  it('posts plain text without mentions, markup or previews', async () => {
    const { slack, api } = setup()
    await api.post(CHANNEL, 'hi', { threadTs: '1.0', key: 'k' })
    expect(slack.calls[0]).toMatchObject({
      method: 'chat.postMessage',
      authorization: `Bearer ${TOKEN}`,
      params: {
        channel: CHANNEL,
        thread_ts: '1.0',
        text: 'hi',
        mrkdwn: 'false',
        parse: 'none',
        link_names: 'false',
        unfurl_links: 'false',
        unfurl_media: 'false'
      }
    })
    expect(JSON.stringify(slack.calls[0].params)).not.toContain(TOKEN)
  })

  it.each([
    ['invalid_auth', 'invalid_auth'],
    ['token_revoked', 'invalid_auth'],
    ['missing_scope', 'missing_scope'],
    ['not_in_channel', 'not_in_channel'],
    ['channel_not_found', 'channel_not_found'],
    ['is_archived', 'channel_archived'],
    ['something_new', 'slack_error']
  ])('maps %s to %s', async (code, reason) => {
    const { slack, api } = setup()
    slack.fail('auth.test', { ok: false, error: code })
    expect(await failure(api.authTest())).toMatchObject({ reason, code })
  })

  it('respects Retry-After of a rate limit', async () => {
    const { slack, api } = setup()
    slack.fail('auth.test', new Response('', { status: 429, headers: { 'retry-after': '7' } }), new Response('', { status: 429 }))
    expect(await failure(api.authTest())).toMatchObject({ reason: 'rate_limited', retryAfterMs: 7000 })
    expect(await failure(api.authTest())).toMatchObject({ reason: 'rate_limited', retryAfterMs: 30000 })
  })

  it('reports a lost connection, a server error and a non-JSON page as network', async () => {
    const { slack, api } = setup()
    slack.fail('auth.test', new Error(`bad header Bearer ${TOKEN}`), new Response('x', { status: 503 }), new Response('<html>'))
    for (let i = 0; i < 3; i++) {
      const error = await failure(api.authTest())
      expect(error.reason).toBe('network')
      expect(`${error.message} ${error.stack} ${String(error.cause)}`).not.toContain(TOKEN)
    }
  })

  it('never repeats an odd error value from Slack', async () => {
    const { slack, api } = setup()
    slack.fail('auth.test', { ok: false, error: `Token ${TOKEN}` })
    expect((await failure(api.authTest())).code).toBe('unknown')
  })

  it('makes no request without a token', async () => {
    const { slack, api } = setup(null)
    expect((await failure(api.authTest())).reason).toBe('not_configured')
    expect(slack.calls).toEqual([])
  })

  it('reads every page, or none when one fails', async () => {
    const { slack, api } = setup()
    const page = (ts: string, cursor: string): Record<string, unknown> => ({
      ok: true,
      messages: [{ ts, text: 'x' }],
      response_metadata: { next_cursor: cursor }
    })
    slack.fail('conversations.replies', page('1.1', 'c2'), page('1.2', ''))
    expect((await api.replies(CHANNEL, '1.0', '1.0')).map((m) => m.ts)).toEqual(['1.1', '1.2'])
    expect(slack.calls[1].params.cursor).toBe('c2')
    slack.fail('conversations.replies', page('1.1', 'c2'), { ok: false, error: 'internal_error' })
    expect((await failure(api.replies(CHANNEL, '1.0', '1.0'))).reason).toBe('slack_error')
  })

  it('checks a channel without posting', async () => {
    const { slack, api } = setup()
    await api.checkChannel(CHANNEL)
    slack.fail('conversations.replies', { ok: false, error: 'not_in_channel' })
    expect((await failure(api.checkChannel(CHANNEL))).reason).toBe('not_in_channel')
    expect(slack.count('chat.postMessage')).toBe(0)
  })
})
