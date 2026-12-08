import { fillEmptyPage } from '@views/commands/commands'

// Non-view module for the empty-page panel: what its two buttons open.

export function openOnEmptyPage(tabId: string, pageId: string, claude: boolean): void {
  void fillEmptyPage(tabId, pageId, claude)
}
