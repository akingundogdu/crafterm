import { describe, it, expect } from 'vitest'
import { namedStatus, statusIn } from '@services/slack/slack-job-status.utils'

const STATUSES = [
  { id: 'progress', title: 'In progress' },
  { id: 'review', title: 'Review' },
  { id: 'test', title: 'Testing' },
  { id: 'manual', title: 'Needs manual test' },
  { id: 'manual-short', title: 'Manual test' },
  { id: 'urgent', title: 'Urgent' },
  { id: 'prod', title: 'Production Issues' },
  { id: 'done', title: 'Done' },
  { id: 'waits', title: 'Not started' },
  { id: 'tr', title: 'Üzerinde Çalışılıyor' }
]
const idOf = (text: string): string => {
  const status = statusIn(text, STATUSES)
  return status.kind === 'named' ? status.id : status.kind
}

describe('statusIn', () => {
  it.each([
    ["crafterm'de login'i düzelt, durumu Urgent olsun", 'urgent'],
    ['statusu review olsun', 'review'],
    ["crafterm'de Production Issues durumunda aç", 'prod'],
    ['fix the login in crafterm. status: Testing', 'test'],
    ['fix it in crafterm and open it in status Review', 'review'],
    ['open it in status Review and ship it', 'review'],
    ['open it in the Testing status', 'test'],
    ["status'u URGENT olsun lütfen", 'urgent'],
    ['DURUMU ÜZERİNDE ÇALIŞILIYOR olsun', 'tr'],
    ['durum: uzerinde calisiliyor', 'tr'],
    ['status: *Production issues*', 'prod'],
    ['urgent durumuna al', 'urgent'],
    ['status: not started', 'waits'],
    ['login çalışmıyor, düzelt, durumu Urgent olsun', 'urgent'],
    ["crafterm'de durumu Urgent olarak açar mısın?", 'urgent']
  ])('reads %s', (text, id) => expect(idOf(text)).toBe(id))

  it.each([
    'fix the review page in crafterm',
    'when it is done, open a pull request',
    'urgent: the login is broken',
    'fix the status review screen',
    'the order status testing page is empty',
    'review durumunda hata var, düzelt',
    'fix the done status',
    'the status is wrong after the review',
    'status. Testing fails on main',
    '> status: Testing\nfix this',
    'the page says "status: Testing", fix it',
    '`status: done` is logged twice',
    'http-status: done'
  ])('takes no status from %s', (text) => expect(idOf(text)).toBe('none'))

  it('takes the longest title', () => {
    expect(idOf('status: needs manual test')).toBe('manual')
    expect(idOf('status: manual test')).toBe('manual-short')
    expect(idOf('needs manual test durumunda aç')).toBe('manual')
  })

  it.each([
    'status: Testing, durumu Urgent olsun',
    'durumu Urgent olmasın',
    'do not open it in status Review',
    'review durumunda açma',
    'durumu Urgent olsun mu?'
  ])('is unsure about %s', (text) => expect(idOf(text)).toBe('unclear'))

  it('treats a title as text, whatever signs it has', () => {
    const odd = [{ id: 'a', title: 'QA (v1.2)+' }, { id: 'b', title: '***' }]
    expect(statusIn('status: QA (v1.2)+', odd)).toEqual({ kind: 'named', id: 'a' })
    expect(statusIn('status: ***', odd)).toEqual({ kind: 'none' })
    expect(statusIn('status: x', [])).toEqual({ kind: 'none' })
  })
})

describe('namedStatus', () => {
  it('goes by the newest message that says anything about it', () => {
    expect(namedStatus(['status: Review', 'status: Testing'], STATUSES)).toEqual({ kind: 'named', id: 'review' })
    expect(namedStatus(["crafterm'de yap", 'status: Testing'], STATUSES)).toEqual({ kind: 'named', id: 'test' })
    expect(namedStatus(['durumu Testing olmasın', 'status: Testing'], STATUSES)).toEqual({ kind: 'unclear' })
  })
})
