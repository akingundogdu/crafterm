import { Store } from '@geajs/core'
import composerStore from './agent-composer.store'

// Non-view module for the composer's PianoPal PM controls: the "Create ticket" toggle and
// the existing ticket's key input. Nothing here talks to PianoPal: the choices, which live
// in the composer store, only shape the prompt Claude receives (see buildPmPreamble).

export const PM_KEY_PLACEHOLDER = 'PM ticket key'
export const PM_CREATE_TEXT = 'Create ticket'
export const PM_CREATE_TITLE =
  'Claude creates a PianoPal PM ticket when the session starts; its key then names the task'
export const PM_CREATE_IGNORED_TITLE = 'Ignored: a PM ticket key is set, so that existing ticket is used instead'

class ComposerPmTicketStore extends Store {
  get isCreateOn(): boolean {
    return composerStore.isCreatePmTicket
  }

  get isKeyMode(): boolean {
    return composerStore.isPmTicketMode
  }

  // The create toggle is on, but a typed key wins over it.
  get isCreateIgnored(): boolean {
    return composerStore.isCreatePmTicket && composerStore.hasPmTicketKey
  }

  get createText(): string {
    return this.isCreateIgnored ? PM_CREATE_TEXT + ' · ignored' : PM_CREATE_TEXT
  }

  get createTitle(): string {
    return this.isCreateIgnored ? PM_CREATE_IGNORED_TITLE : PM_CREATE_TITLE
  }

  toggleCreate(): void {
    composerStore.toggleCreatePmTicket()
  }

  setKey(text: string): void {
    composerStore.setPmTicketKey(text)
  }
}

const store = new ComposerPmTicketStore()
export default store
