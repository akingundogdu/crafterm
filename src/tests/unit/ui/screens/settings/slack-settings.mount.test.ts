// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'

const slackService = vi.hoisted(() => ({ status: vi.fn(), configure: vi.fn(), setToken: vi.fn(), removeToken: vi.fn(), setPermissionAnswers: vi.fn(), setJobStarts: vi.fn(), test: vi.fn() }))
const workLinkService = vi.hoisted(() => ({ status: vi.fn(), setAllowed: vi.fn() }))
const promptConfirm = vi.hoisted(() => vi.fn())
vi.mock('@services', () => ({ slackService, workLinkService }))
vi.mock('@views/components/dialog/confirm', () => ({ promptConfirm }))

const { buildSlackSettings } = await import('@views/screens/settings/tabs/slack/slack-settings')

const TOKEN = 'xoxb-1234567890-test'

function find<T extends HTMLElement = HTMLElement>(host: HTMLElement, name: string): T {
  const el = host.querySelector<T>(`.slack-settings-${name}`)
  if (!el) throw new Error(`no ${name}`)
  return el
}

async function mount(): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  buildSlackSettings(host)
  await vi.waitFor(() => expect(find<HTMLInputElement>(host, 'channel').value).toBe('C0123456789'))
  return host
}

beforeEach(() => {
  document.body.innerHTML = ''
  vi.clearAllMocks()
  slackService.status.mockResolvedValue({ hasToken: false, channelId: 'C0123456789', ownerId: 'U0OWNER01' })
  slackService.configure.mockResolvedValue({ ok: true })
  slackService.setToken.mockResolvedValue({ ok: true })
  workLinkService.status.mockResolvedValue({ isAllowed: false })
})

describe('Slack settings — mount', () => {
  it('shows the saved IDs and only whether a token is set', async () => {
    const host = await mount()
    expect(find<HTMLInputElement>(host, 'owner').value).toBe('U0OWNER01')
    expect(find<HTMLInputElement>(host, 'token').type).toBe('password')
    expect(find(host, 'token-state').textContent?.trim()).toBe('Not set')
  })

  it('saves the IDs and a new token, then clears the token field', async () => {
    const host = await mount()
    find<HTMLInputElement>(host, 'token').value = TOKEN
    find(host, 'save').click()
    await vi.waitFor(() => expect(find(host, 'token-state').textContent).toContain('Set.'))
    expect(slackService.configure).toHaveBeenCalledWith({ channelId: 'C0123456789', ownerId: 'U0OWNER01' })
    expect(slackService.setToken).toHaveBeenCalledWith(TOKEN)
    await vi.waitFor(() => expect(find<HTMLInputElement>(host, 'token').value).toBe(''))
    expect(host.innerHTML).not.toContain(TOKEN)
  })

  it('leaves the stored token alone when the field is empty', async () => {
    const host = await mount()
    find(host, 'save').click()
    await vi.waitFor(() => expect(find(host, 'message').textContent?.trim()).toBe('Saved.'))
    expect(slackService.setToken).not.toHaveBeenCalled()
  })

  it('L3: removes the token only after a confirmation', async () => {
    slackService.status.mockResolvedValue({ hasToken: true, channelId: 'C0123456789', ownerId: 'U0OWNER01' })
    slackService.removeToken.mockResolvedValue({ ok: true })
    const host = await mount()
    const button = find<HTMLButtonElement>(host, 'remove')
    await vi.waitFor(() => expect(button.disabled).toBe(false))
    promptConfirm.mockResolvedValue(false)
    button.click()
    await vi.waitFor(() => expect(promptConfirm).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(button.disabled).toBe(false))
    expect(slackService.removeToken).not.toHaveBeenCalled()

    promptConfirm.mockResolvedValue(true)
    button.click()
    await vi.waitFor(() => expect(find(host, 'token-state').textContent?.trim()).toBe('Not set'))
    expect(slackService.removeToken).toHaveBeenCalledTimes(1)
  })

  it('turns answering permission prompts on, with its warning, and shows a refusal', async () => {
    const saved = { hasToken: true, channelId: 'C0123456789', ownerId: 'U0OWNER01', isAnsweringPermissions: false }
    slackService.status.mockResolvedValue(saved)
    slackService.setPermissionAnswers.mockResolvedValue({ ok: false, error: 'claude_settings_broken' })
    const host = await mount()
    const box = find<HTMLInputElement>(host, 'permissions-input')
    await vi.waitFor(() => expect(box.disabled).toBe(false))
    expect(box.checked).toBe(false)
    expect(find(host, 'permissions-warning').textContent).toContain('let Claude run commands on this Mac')

    box.click()
    await vi.waitFor(() => expect(find(host, 'error').textContent).toContain('settings.json'))
    await vi.waitFor(() => expect(find<HTMLInputElement>(host, 'permissions-input').checked).toBe(false))

    slackService.setPermissionAnswers.mockResolvedValue({ ok: true })
    slackService.status.mockResolvedValue({ ...saved, isAnsweringPermissions: true })
    find(host, 'permissions-input').click()
    await vi.waitFor(() => expect(find(host, 'message').textContent).toContain('can be answered in their thread'))
    expect(slackService.setPermissionAnswers).toHaveBeenLastCalledWith(true)
    expect(find<HTMLInputElement>(host, 'permissions-input').checked).toBe(true)
  })

  it('turns starting sessions on, with its warning, and shows what is stored', async () => {
    const saved = { hasToken: true, channelId: 'C0123456789', ownerId: 'U0OWNER01', isStartingJobs: false }
    slackService.status.mockResolvedValue(saved)
    const host = await mount()
    const box = find<HTMLInputElement>(host, 'jobs-input')
    await vi.waitFor(() => expect(box.disabled).toBe(false))
    expect(box.checked).toBe(false)
    expect(find(host, 'jobs-warning').textContent).toContain('Whoever can write as the bot can then start Claude on this Mac')
    expect(find(host, 'jobs-warning').textContent).toContain('Only turn this on when you trust the server of the bot')

    slackService.setJobStarts.mockResolvedValue({ ok: false, error: 'not_stored' })
    box.click()
    await vi.waitFor(() => expect(find(host, 'error').textContent).toContain('could not be saved'))
    await vi.waitFor(() => expect(find<HTMLInputElement>(host, 'jobs-input').checked).toBe(false))

    slackService.setJobStarts.mockResolvedValue({ ok: true })
    slackService.status.mockResolvedValue({ ...saved, isStartingJobs: true })
    find(host, 'jobs-input').click()
    await vi.waitFor(() => expect(find(host, 'message').textContent).toContain('start a session here'))
    expect(slackService.setJobStarts).toHaveBeenLastCalledWith(true)
    expect(find<HTMLInputElement>(host, 'jobs-input').checked).toBe(true)
  })

  it('turns ticket links on and off without a token, and shows what is stored', async () => {
    workLinkService.status.mockResolvedValue({ isAllowed: true })
    const host = await mount()
    const box = (): HTMLInputElement => find<HTMLInputElement>(host, 'links-input')
    await vi.waitFor(() => expect(box().checked).toBe(true))
    expect(box().disabled).toBe(false)
    expect(box().getAttribute('aria-describedby')).toBe(find(host, 'links-warning').id)
    expect(find(host, 'links-warning').textContent).toContain('Any page in the browser can open such a link')

    workLinkService.setAllowed.mockResolvedValue(true)
    workLinkService.status.mockResolvedValue({ isAllowed: false })
    box().click()
    await vi.waitFor(() => expect(find(host, 'message').textContent).toContain('start no session here'))
    expect(workLinkService.setAllowed).toHaveBeenLastCalledWith(false)

    workLinkService.setAllowed.mockResolvedValue(false)
    box().click()
    await vi.waitFor(() => expect(find(host, 'error').textContent).toContain('could not be saved'))
    await vi.waitFor(() => expect(box().checked).toBe(false))
    expect(slackService.setJobStarts).not.toHaveBeenCalled()
  })

  it('cannot be turned on without a token', async () => {
    const host = await mount()
    expect(find<HTMLInputElement>(host, 'jobs-input').disabled).toBe(true)
    expect(find<HTMLInputElement>(host, 'permissions-input').disabled).toBe(true)
  })

  it('explains a malformed ID and does not test then', async () => {
    slackService.configure.mockResolvedValue({ ok: false, error: 'invalid_channel' })
    const host = await mount()
    find(host, 'test').click()
    await vi.waitFor(() => expect(find(host, 'error').textContent).toContain('not a channel ID'))
    expect(slackService.test).not.toHaveBeenCalled()
  })

  it('tests the saved settings and shows the outcome', async () => {
    slackService.test.mockResolvedValue({ ok: false, reason: 'invalid_auth' })
    const host = await mount()
    find(host, 'test').click()
    await vi.waitFor(() => expect(find(host, 'error').textContent).toContain('rejected the bot token'))

    slackService.test.mockResolvedValue({ ok: true })
    find(host, 'test').click()
    await vi.waitFor(() => expect(find(host, 'message').textContent).toContain('can sign in'))
    expect(host.querySelector('.slack-settings-error')).toBeNull()
  })
})
