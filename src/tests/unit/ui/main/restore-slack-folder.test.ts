// @vitest-environment happy-dom
import { readFileSync } from 'fs'
import { describe, it, expect } from 'vitest'
import type { SavedSidebarNode } from '@repositories/state.types'
import type { SidebarNode } from '@views/types/types'
import { findSlackFolder, slackProjectIdOf } from '@views/tree/slack-folder'

describe('restoring a Slack folder', () => {
  it('finds it by its mark, with its worktree in it, although the folder has a new id', async () => {
    // Modules of the window look up its elements while they load.
    document.body.innerHTML = readFileSync('src/views/index.html', 'utf8').replace(/[^]*<body[^>]*>|<script[^]*?<\/script>|<\/body>[^]*/g, '')
    const { buildSidebar } = await import('@views/main/main.store')
    const worktree = { kind: 'worktree', name: 'x', branch: 'feat/x', worktreePath: '/w/x', status: 'idle', children: [] }
    const saved = [
      {
        kind: 'project',
        id: 'p1',
        name: 'alpha',
        path: '/r',
        children: [
          { kind: 'folder', name: 'Slack', children: [] },
          { kind: 'folder', name: 'Bot', slackProjectId: 'p1', collapsed: true, children: [worktree] }
        ]
      }
    ] as unknown as SavedSidebarNode[]
    const tree: SidebarNode[] = await buildSidebar(saved, [])
    const folder = findSlackFolder(tree, 'p1')
    expect(folder).toMatchObject({ name: 'Bot', collapsed: true })
    const [node] = folder?.children ?? []
    expect(node).toMatchObject({ kind: 'worktree', branch: 'feat/x', worktreePath: '/w/x' })
    expect(slackProjectIdOf(tree, node.id)).toBe('p1')
  }, 60_000)
})
