import { mkdtempSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { beforeEach, describe, it, expect } from 'vitest'
import { isBotToken, isChannelId, isMemberId, loadSlackState, saveSlackState } from '@services/slack/slack-store.service'
import type { SlackConnection, SlackJobRecord } from '@services/slack/slack.types'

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
  permissionRequests: [
    { id: 'r1', number: 2, ts: '1.2', outcome: 'allowed' },
    { id: 'r2', number: 3, ts: null, outcome: null }
  ],
  permissionCount: 3,
  handledTs: ['1.3'],
  aliveAt: 1700000000000
}
const JOB: SlackJobRecord = {
  id: 'job-1',
  ts: '1.4',
  channelId: 'C0123456789',
  sourceKeys: ['C0ALERTS01/1.3', 'C0ALERTS01/1.5'],
  paneStableId: 'p2',
  ticket: 'MPW-105',
  merges: true,
  state: 'done',
  at: 1700000000000,
  owed: { state: 'failed', reason: 'busy' }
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
    const state = { config: CONFIG, isAnsweringPermissions: true, isStartingJobs: true, connections: [CONNECTION], jobs: [JOB] }
    saveSlackState(path, state)
    expect(loadSlackState(path)).toEqual(state)
    expect(readdirSync(join(dir, 'state'))).toEqual(['slack-sessions.json'])
  })

  it('starts empty without a file or with a broken one', () => {
    const empty = { config: { channelId: '', ownerId: '' }, isAnsweringPermissions: false, isStartingJobs: false, connections: [], jobs: [] }
    expect(loadSlackState(path)).toEqual(empty)
    writeFileSync(join(dir, 'broken.json'), '{')
    expect(loadSlackState(join(dir, 'broken.json'))).toEqual(empty)
  })

  it('drops malformed connections and IDs', () => {
    const file = join(dir, 'odd.json')
    const connections = [{ ...CONNECTION, offset: -1 }, { ...CONNECTION, threadTs: 5 }, null, CONNECTION]
    writeFileSync(file, JSON.stringify({ config: { channelId: '#general', ownerId: 7 }, connections }))
    expect(loadSlackState(file)).toMatchObject({ config: { channelId: '', ownerId: '' }, connections: [CONNECTION] })
  })

  it('keeps a damaged job as handled rather than starting it again', () => {
    const file = join(dir, 'jobs.json')
    const jobs = [{ ...JOB, state: 'new', owed: { state: 'failed', reason: 'because' } }, { ...JOB, id: 5 }, null]
    writeFileSync(file, JSON.stringify({ config: CONFIG, isStartingJobs: 1, connections: [], jobs }))
    expect(loadSlackState(file)).toMatchObject({ isStartingJobs: false, jobs: [{ id: 'job-1', state: 'done', owed: null }] })
    expect(loadSlackState(file).jobs).toHaveLength(1)
  })

  it('reads a job from before tickets were kept', () => {
    const file = join(dir, 'old-jobs.json')
    const { ticket: _ticket, ...old } = JOB
    writeFileSync(file, JSON.stringify({ config: CONFIG, jobs: [old, { ...JOB, id: 'job-2', ticket: 7 }] }))
    expect(loadSlackState(file).jobs.map((job) => job.ticket)).toEqual([null, null])
  })

  it('takes an unknown outcome of a request for none', () => {
    const file = join(dir, 'outcome.json')
    const permissionRequests = [{ id: 'r1', number: 1, ts: '1.2', outcome: 'maybe' }]
    writeFileSync(file, JSON.stringify({ config: CONFIG, connections: [{ ...CONNECTION, permissionRequests }] }))
    expect(loadSlackState(file).connections[0].permissionRequests).toEqual([{ ...permissionRequests[0], outcome: null }])
  })

  it('reads a file from before permission requests, and takes only true for the switch', () => {
    const file = join(dir, 'old.json')
    const { permissionRequests: _requests, permissionCount: _count, handledTs: _handled, ...old } = CONNECTION
    const odd = { ...CONNECTION, permissionRequests: [{ id: 1 }, null], permissionCount: 'x', handledTs: [1] }
    writeFileSync(file, JSON.stringify({ config: CONFIG, isAnsweringPermissions: 'yes', connections: [old, odd] }))
    const { isAnsweringPermissions, connections } = loadSlackState(file)
    expect(isAnsweringPermissions).toBe(false)
    for (const connection of connections) expect(connection).toMatchObject({ permissionRequests: [], permissionCount: 0, handledTs: [] })
    expect(connections).toHaveLength(2)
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
