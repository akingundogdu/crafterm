// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('@views/state/spine', () => ({ state: { tree: [] }, settings: { workStatuses: [] } }))
vi.mock('@repositories', () => ({ dailyTaskRepo: { upsert: vi.fn() }, dailyTagRepo: { getAll: () => [] } }))
vi.mock('@views/catalog/catalog', () => ({ projectTree: () => [], findProjectById: () => null }))
vi.mock('@views/screens/daily-plan/daily-plan.store', () => ({
  todayKey: () => '2026-07-13',
  nextOrder: () => 0,
  sanitizeSlug: (raw: string) => raw
}))
vi.mock('@views/screens/daily-plan/daily-plan.entry', () => ({ openTaskInTerminal: vi.fn() }))
vi.mock('@views/screens/daily-plan/board-key-adoption', () => ({
  awaitBoardKey: vi.fn(),
  stopAwaitingBoardKey: vi.fn()
}))
vi.mock('@views/components/dialog/confirm', () => ({ promptConfirm: vi.fn() }))
vi.mock('@views/components/project-select/project-select', async () => {
  const { Component } = await import('@geajs/core')
  return { default: class extends Component {} }
})
vi.mock('@services', () => ({ gitService: { branchesAt: async () => [] }, fsService: {} }))
vi.mock('@views/commands/commands', () => ({ newTab: vi.fn(), setTabWorkStatus: vi.fn() }))
vi.mock('@views/screens/spotlight/spotlight', () => ({ showSpotlight: vi.fn() }))

const { buildAgentComposer } = await import('@views/screens/content/components/agent-composer')
const { default: store } = await import('@views/screens/content/components/agent-composer.store')

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

describe('the agent composer view', () => {
  let host: HTMLElement
  const find = <T extends HTMLElement>(selector: string): T => host.querySelector(selector) as T

  beforeEach(async () => {
    document.body.innerHTML = ''
    store.isCreatePmTicket = false
    store.isPmTicketMode = false
    store.setPmTicketKey('')
    host = buildAgentComposer()
    document.body.appendChild(host)
    await settle()
  })

  it('always shows the Create ticket toggle, off by default', async () => {
    const toggle = find('.composer-pm-ticket-toggle')
    expect(toggle.textContent?.trim()).toBe('Create ticket')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')

    toggle.click()
    await settle()

    expect(store.isCreatePmTicket).toBe(true)
    expect(find('.composer-pm-ticket-toggle').classList.contains('active')).toBe(true)
  })

  it('marks the toggle as ignored while a ticket key is typed', async () => {
    store.isCreatePmTicket = true
    store.isPmTicketMode = true
    store.setPmTicketKey('ABC-1')
    await settle()
    expect(find('.composer-pm-ticket-toggle').classList.contains('is-ignored')).toBe(true)
    expect(find('.composer-pm-ticket-toggle').textContent).toContain('ignored')
  })

  it('says that Claude creates the ticket when the session starts', () => {
    expect(find('.composer-pm-ticket-toggle').title).toBe(
      'Claude creates a PianoPal PM ticket when the session starts; its key then names the task'
    )
  })

  it('stays usable while a submit with the toggle on is opening its terminal', async () => {
    store.isCreatePmTicket = true
    store.isBusy = true
    await settle()
    expect(find<HTMLTextAreaElement>('.agent-composer-input').disabled).toBe(false)
    expect(host.querySelector('[inert]')).toBeNull()
    expect(host.textContent).not.toContain('Creating the ticket')
    store.isBusy = false
  })
})
