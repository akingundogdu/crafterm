import type { SlackMessage } from '@services/slack/slack.types'

export const TOKEN = 'xoxb-1234567890-test-token'
export const BOT = 'U0BOT0001'

interface Call {
  method: string
  params: Record<string, string>
  authorization: string | null
}

type Answer = Record<string, unknown> | Response | Error

const json = (body: unknown): Response => new Response(JSON.stringify(body))

// An in-memory Slack behind the `fetch` the API client gets. `next` holds answers for the
// coming calls of one method; a function answers and may still store the message first.
export class FakeSlack {
  readonly calls: Call[] = []
  readonly thread: SlackMessage[] = []
  readonly next = new Map<string, Array<() => Answer>>()
  seconds = 1700000000 // the part of the message timestamps before the dot
  private seq = 0

  fail(method: string, ...answers: Answer[]): void {
    this.next.set(method, [...(this.next.get(method) ?? []), ...answers.map((a) => () => a)])
  }

  // The message arrives in Slack, but the answer is lost on the way back.
  loseAnswer(): void {
    this.next.set('chat.postMessage', [
      () => {
        this.store(this.calls[this.calls.length - 1].params)
        return new Error(`socket hang up, headers: Bearer ${TOKEN}`)
      }
    ])
  }

  reply(text: string, over: Partial<SlackMessage> = {}): string {
    const ts = this.ts()
    this.thread.push({ ts, text, user: 'U0OWNER01', ...over })
    return ts
  }

  // Texts posted into the thread, without the first message that opened it.
  posted(): string[] {
    return this.thread.filter((m) => m.user === BOT).map((m) => m.text).slice(1)
  }

  count(method: string): number {
    return this.calls.filter((c) => c.method === method).length
  }

  fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const method = String(url).replace('https://slack.com/api/', '')
    const params = Object.fromEntries(new URLSearchParams(String(init?.body)))
    this.calls.push({ method, params, authorization: new Headers(init?.headers).get('authorization') })
    const answer = this.next.get(method)?.shift()?.() ?? this.answer(method, params)
    if (answer instanceof Error) throw answer
    return answer instanceof Response ? answer : json(answer)
  }

  private answer(method: string, params: Record<string, string>): Answer {
    if (method === 'auth.test') return { ok: true, user_id: BOT }
    if (method === 'chat.postMessage') return { ok: true, ts: this.store(params) }
    const root = this.thread.find((m) => m.ts === params.ts)
    if (!root) return { ok: false, error: 'thread_not_found' }
    const newer = this.thread.filter((m) => m === root || Number(m.ts) > Number(params.oldest))
    return {
      ok: true,
      messages: newer.map((m) => ({
        ts: m.ts,
        text: m.text,
        user: m.user,
        bot_id: m.botId,
        subtype: m.subtype,
        files: m.hasFile ? [{ id: 'F1' }] : undefined,
        metadata: m.key ? { event_type: 'crafterm_message', event_payload: { key: m.key } } : undefined
      }))
    }
  }

  private store(params: Record<string, string>): string {
    const ts = this.ts()
    const metadata: { event_payload: { key: string } } = JSON.parse(params.metadata)
    this.thread.push({ ts, text: params.text, user: BOT, botId: 'B1', key: metadata.event_payload.key })
    return ts
  }

  private ts(): string {
    return `${this.seconds}.${String(++this.seq).padStart(6, '0')}`
  }
}
