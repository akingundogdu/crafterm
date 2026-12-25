// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SidebarMode } from '@views/screens/sidebar/sidebar.types'
import type { SearchInputContext } from '@views/screens/sidebar/components/search-input'

const applied = vi.hoisted(() => ({ notebook: vi.fn(), database: vi.fn(), docker: vi.fn(), accounts: vi.fn() }))
vi.mock('@views/screens/database/database', () => ({ dbApplyQuery: applied.database }))
vi.mock('@views/screens/docker/docker', () => ({ dockerApplyQuery: applied.docker }))
vi.mock('@views/screens/accounts/accounts', () => ({ accountsApplyQuery: applied.accounts }))
vi.mock('@views/notebook/notebook', () => ({ nbApplyQuery: applied.notebook, notebookSelectFirst: vi.fn() }))

const { wireSearchInput } = await import('@views/screens/sidebar/components/search-input')

describe('the sidebar search box', () => {
  let input: HTMLInputElement
  let clear: HTMLButtonElement
  let mode: SidebarMode
  const setFilter = vi.fn()
  const setSearchQuery = vi.fn()

  const type = (text: string): void => {
    input.value = text
    input.dispatchEvent(new Event('input'))
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mode = 'terminal'
    input = document.createElement('input')
    clear = document.createElement('button')
    document.body.replaceChildren(input, clear)
    wireSearchInput({
      searchInputEl: input,
      searchClearEl: clear,
      tree: { setFilter, selectFirst: vi.fn() } as Partial<SearchInputContext['tree']> as SearchInputContext['tree'],
      getMode: () => mode,
      setSearchQuery,
      focusList: vi.fn()
    })
  })

  it('clears the text and the filter from the clear button and keeps the box focused', () => {
    type('pay')
    clear.click()
    expect(input.value).toBe('')
    expect(setFilter.mock.calls).toEqual([['pay'], ['']])
    expect(setSearchQuery).toHaveBeenLastCalledWith('')
    expect(document.activeElement).toBe(input)
  })

  it('clears and leaves the box on Escape', () => {
    input.focus()
    type('pay')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(input.value).toBe('')
    expect(setFilter).toHaveBeenLastCalledWith('')
    expect(document.activeElement).not.toBe(input)
  })

  it.each(['notebook', 'database', 'docker', 'accounts'] as const)('clears the %s view, not the tree', (name) => {
    mode = name
    type('x')
    clear.click()
    expect(applied[name].mock.calls).toEqual([['x'], ['']])
    expect(setFilter).not.toHaveBeenCalled()
  })
})
