// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Pane } from '@views/types/types'
import type { PmTicketLink } from '@services/pm-ticket/pm-ticket.types'

const readLinks = vi.fn()
const panes = new Map<string, Pane>()
vi.mock('@views/state/spine', () => ({ panes }))
vi.mock('@services', () => ({ pmTicketService: { readLinks: (ids: string[]) => readLinks(ids) } }))

const { loadPmTicketLink, onPmTicketLinkChanged, syncPmTicketChip } = await import('@views/terminal/pm-ticket-link')

const LINK: PmTicketLink = {
  key: 'ABC-42',
  taskId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  release: '3.0.0'
}

function pane(id: string, stableId: string): Pane {
  const el = document.createElement('div')
  el.innerHTML = '<span class="pane-header-ticket" style="display: none"></span><button class="pane-daily-chip"></button>'
  const created = { id, stableId, el } as Pane
  panes.set(id, created)
  return created
}

const chipOf = (p: Pane): HTMLElement => p.el.querySelector('.pane-header-ticket') as HTMLElement

describe('the PM ticket chip', () => {
  beforeEach(() => {
    panes.clear()
    readLinks.mockReset()
    onPmTicketLinkChanged('stable-1', null)
  })

  it('shows the key of a restored pane that is already linked', async () => {
    const p = pane('1', 'stable-1')
    readLinks.mockResolvedValue({ 'stable-1': LINK })

    await loadPmTicketLink(p)

    expect(readLinks).toHaveBeenCalledWith(['stable-1'])
    expect(chipOf(p).textContent).toBe('ABC-42')
    expect(chipOf(p).title).toBe('PM ticket ABC-42 · release 3.0.0')
    expect(chipOf(p).style.display).toBe('')
  })

  it('stays hidden for a pane without a link', async () => {
    const p = pane('1', 'stable-1')
    readLinks.mockResolvedValue({})
    await loadPmTicketLink(p)
    expect(chipOf(p).style.display).toBe('none')
  })

  it('follows link changes of its own pane only', () => {
    const mine = pane('1', 'stable-1')
    const other = pane('2', 'stable-2')

    onPmTicketLinkChanged('stable-1', { ...LINK, release: null })
    expect(chipOf(mine).textContent).toBe('ABC-42')
    expect(chipOf(mine).title).toBe('PM ticket ABC-42')
    expect(chipOf(other).style.display).toBe('none')

    onPmTicketLinkChanged('stable-1', null)
    expect(chipOf(mine).textContent).toBe('')
    expect(chipOf(mine).style.display).toBe('none')
  })

  it('does not repeat a key the daily-task chip already shows', () => {
    const p = pane('1', 'stable-1')
    const daily = p.el.querySelector('.pane-daily-chip') as HTMLElement
    daily.textContent = 'ABC-42'
    onPmTicketLinkChanged('stable-1', LINK)
    expect(chipOf(p).style.display).toBe('none')

    daily.textContent = 'ABC-7'
    syncPmTicketChip(p)
    expect(chipOf(p).textContent).toBe('ABC-42')
  })
})
