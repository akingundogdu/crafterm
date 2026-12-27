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
    ["crafterm'de durumu Urgent olarak açar mısın?", 'urgent'],
    ['Review durumunda başlat', 'review'],
    ['Review durumunda açılsın', 'review'],
    ['start a new session with status Testing', 'test'],
    ['set the status Review', 'review'],
    ['  fix it.\n\n\n   status:   Testing\n\n', 'test'],
    ['durumu Urgent olarak ayarla', 'urgent'],
    ["crafterm'de durumu Urgent olarak işaretle ve ship et", 'urgent'],
    ['durumu Urgent yap', 'urgent'],
    ['durumu Urgent yap lütfen', 'urgent'],
    ['durumu Urgent yapar mısın?', 'urgent'],
    ['Review durumuna al\nsonra testleri yaz', 'review'],
    ['put it in status Review', 'review'],
    ['fix it, then put the session in the Review status', 'review'],
    ['can you open it in crafterm in status Review?', 'review']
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
    'http-status: done',
    'ödeme durumu review olarak güncellensin',
    'Review durumunda açılan modalı düzelt',
    'Review durumunda yapılacaklar listesi',
    'set status review and open the modal',
    'add a filter for orders in status Review',
    'orders in status Review, add a filter',
    'kullanıcı durumu Urgent olsun diye bir seçenek ekle',
    'status Review yap butonunu ekle',
    'Review durumuna al butonu ekle',
    'durumu Urgent olarak işaretle butonu ekle',
    'users open tickets in status Review, fix the list',
    'users open it in status Review, fix the list',
    'start page shows orders with status Review.',
    'open tickets in status Review are missing, open tickets in status Review'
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

  // A new job is not finished yet, however the message is meant.
  it.each([
    'status: Done',
    'durumu Done olsun',
    'ödeme durumu done olarak güncellensin',
    'Done durumunda açılan modalı düzelt',
    'set status done and open the modal'
  ])('never takes the status for finished work: %s', (text) => {
    expect(idOf(text)).toMatch(/^(none|unclear)$/)
    expect(statusIn('durumu Bitti olsun', [{ id: 'b', title: 'Bitti' }])).toEqual({ kind: 'unclear' })
  })

  it.each([
    ['line breaks', '\n'],
    ['line breaks with spaces', '\n '],
    ['spaces', ' '],
    ['stars', '* '],
    ['words for status', 'status '],
    ['openings', 'open it in '],
    ['titles', 'review ']
  ])('reads a very long message of %s quickly, and a status at its end', (_name, part) => {
    const startedAt = performance.now()
    expect(idOf(part.repeat(40_000 / part.length) + '\n. status: Testing')).toBe('test')
    expect(performance.now() - startedAt).toBeLessThan(1000)
  })

  it('does not read a quote as said because the message is long', () => {
    expect(idOf('```\n' + 'x '.repeat(5000) + 'status: Testing\n' + 'x '.repeat(10) + '\n```')).toBe('none')
  })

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
