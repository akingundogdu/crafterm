import { Store } from '@geajs/core'
import composerStore from './agent-composer.store'

// Non-view module for the composer's PianoPal PM controls. Nothing here talks to
// PianoPal: the choices only add instructions to the prompt Claude receives (see
// buildPmPreamble in agent-composer.store). The selection lives in the composer store.

export const PM_KEY_PLACEHOLDER = 'PM ticket key'
export const PM_CREATE_CHIP_TEXT = 'Create PM ticket'
export const PM_CREATE_CHIP_TITLE = 'The Claude session creates a PianoPal PM ticket before it starts'
export const PM_CREATE_IGNORED_TITLE = 'Ignored: a PM ticket key is set, so that existing ticket is used instead'

class ComposerPmTicketStore extends Store {
  get isCreateOn(): boolean {
    return composerStore.isCreatePmTicket
  }

  get isKeyMode(): boolean {
    return composerStore.isPmTicketMode
  }

  get isKeySet(): boolean {
    return composerStore.hasPmTicketKey
  }

  get chipText(): string {
    return composerStore.hasPmTicketKey ? PM_CREATE_CHIP_TEXT + ' · ignored' : PM_CREATE_CHIP_TEXT
  }

  get chipTitle(): string {
    return composerStore.hasPmTicketKey ? PM_CREATE_IGNORED_TITLE : PM_CREATE_CHIP_TITLE
  }

  removeCreate(): void {
    composerStore.toggleCreatePmTicket()
  }

  setKey(text: string): void {
    composerStore.setPmTicketKey(text)
  }
}

const store = new ComposerPmTicketStore()
export default store
