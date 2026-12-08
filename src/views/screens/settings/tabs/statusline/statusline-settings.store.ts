import { Store } from '@geajs/core'
import { UITexts } from '@texts'
import { statuslineClient } from '@services/statusline/statusline.client'
import type { StatuslineStatus } from '@services/statusline/statusline.types'

// Reactive mirror of the Claude statusline bridge state for the settings block.
class StatuslineSettingsStore extends Store {
  installed = false
  previousCommand: string | null = null
  error: string | null = null
  busy = false
}

const store = new StatuslineSettingsStore()
export default store

// Re-reads whether the bridge is installed and which previous command it wraps.
export async function loadStatusline(): Promise<void> {
  try {
    applyStatus(await statuslineClient.status())
  } catch {
    store.error = UITexts.Settings.sidebar.statusline.failed.trim()
  }
}

// Installs the bridge, or uninstalls it when it is installed, then re-reads the state.
export async function toggleStatusline(): Promise<void> {
  if (store.busy) return
  store.busy = true
  store.error = null
  const copy = UITexts.Settings.sidebar.statusline
  try {
    const result = store.installed ? await statuslineClient.uninstall() : await statuslineClient.install()
    if (!result.ok) store.error = copy.failed + (result.error ?? '')
  } catch (e) {
    store.error = copy.failed + (e instanceof Error ? e.message : String(e))
  }
  store.busy = false
  await loadStatusline()
}

function applyStatus(status: StatuslineStatus): void {
  store.installed = status.installed
  store.previousCommand = status.previousCommand
}
