// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Pane } from '@views/types/types'
import type { SlackStatus } from '@services/slack/slack.types'

const panes = new Map<string, Pane>()
const pushNotification = vi.fn()
const promptConfirm = vi.fn()
const slackService = { status: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }
vi.mock('@views/state/spine', () => ({ panes, pushNotification: (...args: unknown[]) => pushNotification(...args) }))
vi.mock('@services', () => ({ slackService }))
vi.mock('@views/components/dialog/confirm', () => ({ promptConfirm: (opts: unknown) => promptConfirm(opts) }))

const { createPaneHeader } = await import('@views/terminal/components/pane-header')
const { connectToSlack, loadSlackStatus, onSlackFailed, onSlackStatusChanged, slackMenuItem, slackTabMenuItem, syncSlackChip } =
  await import('@views/terminal/slack-link')

const READY: SlackStatus = {
  hasToken: true,
  isReady: true,
  channelId: 'C0123456789',
  ownerId: 'U0OWNER01',
  connectedPaneIds: [],
  pausedPaneIds: []
}

function pane(id: string, over: Partial<Pane> = {}): Pane {
  const noop = (): void => {}
  const { header } = createPaneHeader({ onTaskChipClick: noop, onMenuClick: noop, onPopOutClick: noop, onCloseClick: noop })
  const created = { id, stableId: `stable-${id}`, title: `Pane ${id}`, claude: true, el: header, ...over } as Pane
  panes.set(id, created)
  return created
}

const isChipShown = (p: Pane): boolean => p.el.querySelector<HTMLElement>('.pane-header-slack')?.style.display === ''

beforeEach(() => {
  panes.clear()
  vi.clearAllMocks()
  slackService.connect.mockResolvedValue({ ok: true })
  onSlackStatusChanged(READY)
})

describe('the Slack chip', () => {
  it('shows on connected panes only, also on one created later', () => {
    const mine = pane('1')
    const other = pane('2')
    onSlackStatusChanged({ ...READY, connectedPaneIds: ['stable-1', 'stable-3'] })
    expect([isChipShown(mine), isChipShown(other)]).toEqual([true, false])
    const later = pane('3')
    syncSlackChip(later)
    expect(isChipShown(later)).toBe(true)
    onSlackStatusChanged(READY)
    expect(isChipShown(mine)).toBe(false)
  })

  it('M3: tells a paused connection from an active one', () => {
    const p = pane('1')
    const chip = p.el.querySelector('.pane-header-slack')
    onSlackStatusChanged({ ...READY, connectedPaneIds: ['stable-1'], pausedPaneIds: ['stable-1'] })
    expect(isChipShown(p)).toBe(true)
    expect(chip?.textContent).toBe('Slack paused')
    onSlackStatusChanged({ ...READY, connectedPaneIds: ['stable-1'] })
    expect(chip?.textContent).toBe('Slack')
    expect(chip?.className).toBe('pane-header-slack')
  })

  it('is read from main at start', async () => {
    const p = pane('1')
    slackService.status.mockResolvedValue({ ...READY, connectedPaneIds: ['stable-1'] })
    await loadSlackStatus()
    expect(isChipShown(p)).toBe(true)
  })
})

describe('the menu entry', () => {
  it('is for Claude panes only', () => {
    expect(slackMenuItem(pane('1', { claude: false }))).toBeNull()
    expect(slackMenuItem(undefined)).toBeNull()
    expect(slackMenuItem(pane('2'))?.label).toBe('Connect to Slack')
  })

  it('disconnects a connected pane, also after Claude ended', () => {
    const p = pane('1', { claude: false })
    onSlackStatusChanged({ ...READY, connectedPaneIds: ['stable-1'] })
    const item = slackMenuItem(p)
    expect(item?.label).toBe('Disconnect from Slack')
    item?.run()
    expect(slackService.disconnect).toHaveBeenCalledWith('stable-1')
  })

  it('says where to set it up until everything is set, and does not connect', async () => {
    onSlackStatusChanged({ ...READY, isReady: false })
    const p = pane('1')
    expect(slackMenuItem(p)?.label).toContain('Settings → Slack')
    await connectToSlack(p)
    expect(promptConfirm.mock.calls[0][0].message).toContain('Settings → Slack')
    expect(slackService.connect).not.toHaveBeenCalled()
  })

  it('is one entry for a tab with one Claude pane and a submenu for several', () => {
    pane('1')
    pane('2', { claude: false })
    expect(slackTabMenuItem(['1', '2'])?.label).toBe('Connect to Slack')
    expect(slackTabMenuItem(['2'])).toBeNull()
    pane('3')
    expect(slackTabMenuItem(['1', '2', '3'])?.children?.map((c) => c.label)).toEqual([
      'Connect to Slack: Pane 1',
      'Connect to Slack: Pane 3'
    ])
  })
})

describe('connecting', () => {
  it('asks first and names the channel and who can read it', async () => {
    promptConfirm.mockResolvedValue(false)
    await connectToSlack(pane('1'))
    expect(promptConfirm.mock.calls[0][0].message).toMatch(/From now on.*posted.*C0123456789.*members can read it/)
    expect(slackService.connect).not.toHaveBeenCalled()

    promptConfirm.mockResolvedValue(true)
    await connectToSlack(pane('1'))
    expect(slackService.connect).toHaveBeenCalledWith('stable-1', 'Pane 1')
  })

  it('explains a refusal', async () => {
    promptConfirm.mockResolvedValue(true)
    slackService.connect.mockResolvedValue({ ok: false, reason: 'not_in_channel' })
    await connectToSlack(pane('1'))
    expect(promptConfirm.mock.lastCall?.[0].message).toContain('Invite it')
  })

  it('shows a later failure as a notification of the pane', () => {
    pane('1')
    onSlackFailed({ paneStableId: 'stable-1', reason: 'rate_limited' })
    expect(pushNotification).toHaveBeenCalledWith('1', 'Pane 1', 'Slack', expect.stringContaining('fewer requests'))
  })
})
