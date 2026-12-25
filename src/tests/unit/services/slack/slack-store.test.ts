import { mkdtempSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, it, expect } from 'vitest'
import { isBotToken, isChannelId, isMemberId, loadSlackState, saveSlackState } from '@services/slack/slack-store.service'
import type { SlackConnection } from '@services/slack/slack.types'

const CONNECTION: SlackConnection = {
  paneStableId: 'p1',
  sessionId: 's1',
  channelId: 'C0123456789',
  threadTs: '1.0',
  lastSeenTs: '1.1',
  offset: 42,
  lastPostedKey: 'a/0',
  inflightKey: null,
  questionId: null,
  permissionId: null,
  queuedTs: null,
  toldHolds: ['busy'],
  aliveAt: 1700000000000
}
const CONFIG = { channelId: 'C0123456789', ownerId: 'U0OWNER01' }

let dir = ''
let path = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'slack-store-'))
  path = join(dir, 'state', 'slack-sessions.json')
})

describe('slack state file', () => {
  it('round-trips and leaves no temp file', () => {
    saveSlackState(path, { config: CONFIG, connections: [CONNECTION] })
    expect(loadSlackState(path)).toEqual({ config: CONFIG, connections: [CONNECTION] })
    expect(readdirSync(join(dir, 'state'))).toEqual(['slack-sessions.json'])
  })

  it('starts empty without a file or with a broken one', () => {
    const empty = { config: { channelId: '', ownerId: '' }, connections: [] }
    expect(loadSlackState(path)).toEqual(empty)
    writeFileSync(join(dir, 'broken.json'), '{')
    expect(loadSlackState(join(dir, 'broken.json'))).toEqual(empty)
  })

  it('drops malformed connections and IDs', () => {
    const file = join(dir, 'odd.json')
    const connections = [{ ...CONNECTION, offset: -1 }, { ...CONNECTION, threadTs: 5 }, null, CONNECTION]
    writeFileSync(file, JSON.stringify({ config: { channelId: '#general', ownerId: 7 }, connections }))
    expect(loadSlackState(file)).toEqual({ config: { channelId: '', ownerId: '' }, connections: [CONNECTION] })
  })

  it('knows the shape of a token, a channel and a member', () => {
    expect([isBotToken('xoxb-1234567890-ab'), isBotToken('xapp-1234567890-ab'), isBotToken('xoxb-1\n23456789012')]).toEqual([
      true,
      false,
      false
    ])
    expect([isChannelId('C0123456'), isChannelId('D0123456'), isMemberId('U0123456'), isMemberId('B0123456')]).toEqual([
      true,
      false,
      true,
      false
    ])
  })
})
