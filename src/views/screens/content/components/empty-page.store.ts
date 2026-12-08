import { fillEmptyPage } from '@views/commands/commands'
import { state } from '@views/state/spine'
import { findTab } from '@views/tree/tree'
import { UITexts } from '@texts'

// Non-view module for the empty-page panel: what its two buttons open.

// The Claude button's label: it resumes the session the page last held, if any.
export function claudeButtonLabel(tabId: string, pageId: string): string {
  const page = findTab(state.tree, tabId)?.pages.find((p) => p.id === pageId)
  return page?.resumeClaudeSessionId ? UITexts.Pages.empty.resumeClaude : UITexts.Pages.empty.claude
}

export function openOnEmptyPage(tabId: string, pageId: string, claude: boolean): void {
  void fillEmptyPage(tabId, pageId, claude)
}
