import type { SidebarNode } from '@views/types/types'
import type { TreeView } from '@views/components/treeview/treeview'
import type { SidebarMode } from '../sidebar.types'
import { dbApplyQuery } from '@views/screens/database/database'
import { dockerApplyQuery } from '@views/screens/docker/docker'
import { accountsApplyQuery } from '@views/screens/accounts/accounts'
import { nbApplyQuery, notebookSelectFirst } from '@views/notebook/notebook'

// Collaborators the search box needs from the shell.
export interface SearchInputContext {
  searchInputEl: HTMLInputElement
  searchClearEl: HTMLButtonElement
  tree: TreeView<SidebarNode>
  getMode: () => SidebarMode
  setSearchQuery: (q: string) => void
  focusList: () => void
}

// Wire the shared search box: dispatch the query to the active view, and handle the
// clear button, ESC (clear/blur) + ArrowDown (step into the result list).
export function wireSearchInput(ctx: SearchInputContext): void {
  const { searchInputEl, searchClearEl, tree, getMode, setSearchQuery, focusList } = ctx
  const applyQuery = (query: string): void => {
    const sidebarMode = getMode()
    if (sidebarMode === 'notebook') nbApplyQuery(query)
    else if (sidebarMode === 'database') dbApplyQuery(query)
    else if (sidebarMode === 'docker') dockerApplyQuery(query)
    else if (sidebarMode === 'accounts') accountsApplyQuery(query)
    else {
      setSearchQuery(query)
      tree.setFilter(query)
    }
  }
  const clear = (): void => {
    searchInputEl.value = ''
    applyQuery('')
  }
  searchInputEl.addEventListener('input', () => applyQuery(searchInputEl.value))
  searchClearEl.addEventListener('click', () => {
    clear()
    searchInputEl.focus()
  })
  searchInputEl.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      clear()
      searchInputEl.blur()
    } else if (e.key === 'ArrowDown') {
      // step from the search box into the result list
      e.preventDefault()
      focusList()
      if (getMode() === 'notebook') notebookSelectFirst()
      else tree.selectFirst()
    }
  })
}

export function focusSearch(searchInputEl: HTMLInputElement): void {
  searchInputEl.focus()
  searchInputEl.select()
}
