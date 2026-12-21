import { describe, it, expect, vi } from 'vitest'
import type { TabNode } from '@views/types/types'

vi.mock('@views/commands/commands', () => ({ fillEmptyPage: vi.fn() }))
const state = { tree: [] as TabNode[] }
vi.mock('@views/state/spine', () => ({ state }))

const { claudeButtonLabel } = await import('@views/screens/content/components/empty-page.store')

const tabWith = (resumeClaudeSessionId?: string): TabNode => ({
  kind: 'tab',
  id: 't1',
  title: 't1',
  titleLocked: false,
  color: null,
  pinned: false,
  pages: [{ id: 'E', title: 'Page 1', root: { type: 'leaf', paneId: '' }, resumeClaudeSessionId }],
  activePageId: 'E'
})

describe('empty-page Claude button', () => {
  it('offers a new Claude terminal when the page holds no closed session', () => {
    state.tree = [tabWith()]
    expect(claudeButtonLabel('t1', 'E')).toBe('Claude terminal')
  })

  it('offers to resume the session the page last held', () => {
    state.tree = [tabWith('sess-1')]
    expect(claudeButtonLabel('t1', 'E')).toBe('Resume Claude session')
  })
})
