import { Store } from '@geajs/core'
import composerStore from './agent-composer.store'
import type { WorkStatus } from '@views/types/types'

// Non-view module for the composer's status chip. The choice itself lives in the
// composer store (the "/" menu and submit() act on it); this store only reads it and
// clears it.

class ComposerStatusStore extends Store {
  get status(): WorkStatus | null {
    return composerStore.selectedStatus
  }

  clear(): void {
    composerStore.clearStatus()
  }
}

const store = new ComposerStatusStore()
export default store
