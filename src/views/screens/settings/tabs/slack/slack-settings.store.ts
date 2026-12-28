import { Store } from '@geajs/core'
import { UITexts } from '@texts'
import { slackService, workLinkService } from '@services'
import { promptConfirm } from '@views/components/dialog/confirm'
import type { SlackConfig } from '@services/slack/slack.types'

// State of the Slack settings tab. The bot token is not in it: the tab sends a new one to
// main and only ever learns whether one is stored.
class SlackSettingsStore extends Store {
  hasToken = false
  isAnsweringPermissions = false
  isStartingJobs = false
  isAllowingLinks = false
  busy = false
  message = ''
  isError = false
}

const store = new SlackSettingsStore()
export default store

const copy = UITexts.Slack.settings

function show(message: string, isError: boolean): void {
  store.message = message
  store.isError = isError
}

// Reads the saved settings; the caller fills its inputs with the returned IDs.
export async function loadSlackSettings(): Promise<SlackConfig> {
  show('', false)
  try {
    const { hasToken, channelId, ownerId, isAnsweringPermissions, isStartingJobs } = await slackService.status()
    store.hasToken = hasToken
    store.isAnsweringPermissions = isAnsweringPermissions
    store.isStartingJobs = isStartingJobs
    return { channelId, ownerId }
  } catch {
    show(copy.failed, true)
    return { channelId: '', ownerId: '' }
  }
}

async function storeSettings(config: SlackConfig, token: string): Promise<boolean> {
  const saved = await slackService.configure(config)
  const result = saved.ok && token ? await slackService.setToken(token) : saved
  if (!result.ok) {
    show(copy.errors[result.error], true)
    return false
  }
  if (token) store.hasToken = true
  show(copy.saved, false)
  return true
}

// Saves the IDs, and the token when one was entered. Returns whether everything was stored.
export async function saveSlackSettings(config: SlackConfig, token: string): Promise<boolean> {
  if (store.busy) return false
  store.busy = true
  try {
    return await storeSettings(config, token)
  } catch {
    show(copy.failed, true)
    return false
  } finally {
    store.busy = false
  }
}

// Removes the stored token after a confirmation. Every session is disconnected with it.
export async function removeSlackToken(): Promise<void> {
  if (store.busy) return
  store.busy = true
  try {
    const { removeTitle: title, removeMessage: message, remove: confirmText } = copy
    if (!(await promptConfirm({ title, message, confirmText }))) return
    const result = await slackService.removeToken()
    if (result.ok) {
      store.hasToken = false
      store.isAnsweringPermissions = false
      store.isStartingJobs = false
    } else {
      // The token may be gone although Claude's settings could not be changed.
      const { hasToken, isAnsweringPermissions, isStartingJobs } = await slackService.status()
      store.hasToken = hasToken
      store.isAnsweringPermissions = isAnsweringPermissions
      store.isStartingJobs = isStartingJobs
    }
    show(result.ok ? copy.removed : copy.errors[result.error], !result.ok)
  } catch {
    show(copy.failed, true)
  } finally {
    store.busy = false
  }
}

// Turns answering permission prompts from the thread on or off, and shows what main made of it.
export async function setPermissionAnswers(isOn: boolean): Promise<void> {
  if (store.busy) return
  store.busy = true
  try {
    const result = await slackService.setPermissionAnswers(isOn)
    store.isAnsweringPermissions = (await slackService.status()).isAnsweringPermissions
    if (result.ok) show(isOn ? copy.permissionsOn : copy.permissionsOff, false)
    else show(copy.errors[result.error], true)
  } catch {
    show(copy.failed, true)
  } finally {
    store.busy = false
  }
}

// Turns starting sessions for jobs from Slack on or off, and shows what main made of it.
export async function setJobStarts(isOn: boolean): Promise<void> {
  if (store.busy) return
  store.busy = true
  try {
    const result = await slackService.setJobStarts(isOn)
    store.isStartingJobs = (await slackService.status()).isStartingJobs
    if (result.ok) show(isOn ? copy.jobsOn : copy.jobsOff, false)
    else show(copy.errors[result.error], true)
  } catch {
    show(copy.failed, true)
  } finally {
    store.busy = false
  }
}

// Reads whether ticket links in the browser may start sessions. It has nothing to do with Slack's
// token or status.
export async function loadLinkStarts(): Promise<void> {
  try {
    store.isAllowingLinks = (await workLinkService.status()).isAllowed
  } catch {
    show(copy.failed, true)
  }
}

export async function setLinkStarts(isOn: boolean): Promise<void> {
  if (store.busy) return
  store.busy = true
  const texts = UITexts.WorkLink.settings
  try {
    const isStored = await workLinkService.setAllowed(isOn)
    store.isAllowingLinks = (await workLinkService.status()).isAllowed
    if (isStored) show(isOn ? texts.on : texts.off, false)
    else show(texts.notStored, true)
  } catch {
    show(copy.failed, true)
  } finally {
    store.busy = false
  }
}

// Asks Slack whether the saved token and channel work.
export async function testSlackSettings(): Promise<void> {
  if (store.busy) return
  store.busy = true
  show(copy.testing, false)
  try {
    const result = await slackService.test()
    show(result.ok ? copy.testOk : UITexts.Slack.failures[result.reason], !result.ok)
  } catch {
    show(copy.failed, true)
  } finally {
    store.busy = false
  }
}
