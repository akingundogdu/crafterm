// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { TabNode } from '@views/types/types'

// The composer decides by `isShown` whether a new terminal may take the focus, so the
// content area must report every switch between the start screen and a terminal.
vi.mock('@views/screens/content/components/agent-composer', () => ({
  buildAgentComposer: () => document.createElement('div'),
  refreshAgentComposer: () => {}
}))
vi.mock('@views/screens/content/components/agent-composer.store', () => ({
  default: { setShown: (isShown: boolean) => setShown(isShown) }
}))
vi.mock('@views/screens/content/components/side-by-side-bar', () => ({}))
vi.mock('@views/screens/content/components/empty-page', () => ({ buildEmptyPage: () => document.createElement('div') }))
vi.mock('@views/screens/content/components/popped-out-placeholder', () => ({}))
vi.mock('@views/pane/pane', () => ({ mountPanes: () => {} }))
vi.mock('@views/terminal/terminal', () => ({ mountPanes: () => {} }))

const setShown = vi.fn()
document.body.innerHTML = '<div id="content"></div>'
const { state } = await import('@views/state/state')
const { emptyLayout, singlePage } = await import('@views/tree/tree')
const { contentController } = await import('@views/screens/content/content.controller')

describe('the content area and the composer', () => {
  beforeEach(() => {
    setShown.mockClear()
    const tab = { kind: 'tab', id: 't1', title: 'x', titleLocked: false, color: null, pinned: false, ...singlePage(emptyLayout()) }
    state.tree = [tab as TabNode]
  })

  it('reports the composer as shown only while no tab is active', () => {
    state.activeTabId = null
    contentController.renderContent()
    expect(setShown).toHaveBeenLastCalledWith(true)

    state.activeTabId = 't1'
    contentController.renderContent()
    expect(setShown).toHaveBeenLastCalledWith(false)
  })
})
