import { test, expect, type Page } from '@playwright/test'
import { homedir } from 'node:os'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { freshStateDir, launchApp, readState, closeApp } from './_harness.js'

// The sidebar shows every list by creation date, oldest first. State saved before nodes had a
// date is migrated at launch: a tab takes the date of its Claude transcript, everything else
// keeps its place. One real-app session from the old state file, then a relaunch.
// HR-5: throwaway state dir and Claude dir only. No seeded leaf is marked as a Claude pane, so
// loading one never runs the claude CLI.

const march = (day: number): string => `2026-03-${String(day).padStart(2, '0')}T10:00:00.000Z`
const sessionId = (n: number): string => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`

// Title -> day of the tab's transcript.
const DAYS: Record<string, number> = {
  'Running late': 15,
  'Waiting late': 14,
  'Running early': 12,
  'Waiting early': 11,
  'Pin new': 16,
  'Pin old': 10,
  'Free late': 18,
  'Free early': 13,
  'Nested third': 17,
  'Nested fourth': 19,
  'Nested first': 9
}
const LOST = 'Nested lost' // has no transcript

let nextId = 1
const transcripts = new Map<string, string>() // session id -> date

// `via`: the saved id under which the transcript is stored.
function tab(title: string, via: 'stableId' | 'claudeSessionId', extra: Record<string, unknown> = {}): Record<string, unknown> {
  const leaf = { type: 'leaf', cwd: homedir(), stableId: sessionId(nextId++), claudeSessionId: sessionId(nextId++) }
  if (DAYS[title]) transcripts.set(leaf[via], march(DAYS[title]))
  return { kind: 'tab', title, titleLocked: true, color: null, pinned: false, status: 'idle', root: leaf, ...extra }
}
const container = (kind: string, name: string, children: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind, name, color: null, collapsed: false, pinned: false, children, ...extra
})

const progress = { markedStatus: 'progress' }
// The pinned tabs load at startup, so the pins pick the loaded part of In progress. Pin times
// run against the dates.
const TREE = [
  tab('Pin new', 'stableId', { pinned: true, pinnedAt: 1 }),
  tab('Free late', 'claudeSessionId'),
  container('project', 'Project', [
    container('folder', 'Folder A', [
      tab('Running late', 'stableId', { ...progress, pinned: true, pinnedAt: 2 }),
      tab('Waiting late', 'claudeSessionId', progress)
    ]),
    container('worktree', 'Worktree B', [tab('Running early', 'stableId', { ...progress, pinned: true, pinnedAt: 3 })], {
      branch: 'feat/b', worktreePath: '/tmp/e2e-date-order-b', status: 'idle'
    })
  ], { id: 'proj-date-order', path: '/tmp/e2e-date-order' }),
  container('folder', 'Nested', [
    tab('Nested third', 'claudeSessionId'),
    tab(LOST, 'claudeSessionId'),
    tab('Nested fourth', 'claudeSessionId'),
    tab('Nested first', 'claudeSessionId')
  ]),
  tab('Free early', 'claudeSessionId'),
  tab('Pin old', 'stableId', { pinned: true, pinnedAt: 4 }),
  tab('Waiting early', 'claudeSessionId', progress)
]

// Section headers ("# title") and row labels, top to bottom, as shown.
async function rows(win: Page): Promise<string[]> {
  return win.locator('#tab-list').evaluate((list) =>
    [...list.querySelectorAll('.crtree-section, .crtree-card')].map((el) =>
      el.classList.contains('crtree-card')
        ? (el.querySelector('.crtree-label')?.textContent ?? '')
        : '# ' + [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('').trim()
    )
  )
}
const card = (win: Page, title: string) => win.locator('#tab-list .crtree-card', { hasText: title }).first()

// Drop a row on the top edge of another one ('before'). The target is scrolled into view first:
// a scroll after the mouse is down would put another row under the pointer.
async function dragBefore(win: Page, title: string, target: string): Promise<void> {
  await card(win, target).scrollIntoViewIfNeeded()
  await card(win, title).dragTo(card(win, target), { targetPosition: { x: 30, y: 3 } })
}

function expected(over: { waiting?: string[]; free?: unknown[]; nested?: string[] } = {}): unknown[] {
  return [
    '# In progress', 'Running early', 'Running late', ...(over.waiting ?? ['Waiting early', 'Waiting late']),
    '# Pinned', 'Pin old', 'Pin new',
    '# Free', 'Free early', 'Free late', ...(over.free ?? []),
    'Project', 'Folder A', 'Worktree B',
    'Nested', ...(over.nested ?? ['Nested first', 'Nested third', LOST, 'Nested fourth'])
  ]
}

interface SavedNode {
  title?: string
  name?: string
  createdAt?: number
  orderAt?: number
  children?: SavedNode[]
}
const flatten = (nodes: SavedNode[]): SavedNode[] => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])])
const savedNodes = (dir: string): SavedNode[] => flatten(readState(dir)?.tree ?? [])
const savedTab = (dir: string, title: string): SavedNode | undefined => savedNodes(dir).find((n) => n.title === title)

test('sidebar: old state is dated from the transcripts, and rows stay in date order', async () => {
  const dir = freshStateDir('crafterm-e2e-dates-')
  const claudeDir = join(dir, 'claude')
  const env = { CRAFTERM_CLAUDE_DIR: claudeDir }
  const oldState = JSON.stringify({
    schemaVersion: 4,
    tree: TREE,
    lazyLoad: { enabled: true, loadAtStartup: ['pinned'] },
    askProjectOnNew: false // "+" opens a terminal right away instead of the project picker
  })
  writeFileSync(join(dir, 'crafterm-state.json'), oldState)
  mkdirSync(join(claudeDir, '-w-proj'), { recursive: true })
  for (const [id, timestamp] of transcripts) {
    const lines = [{ type: 'summary', summary: 'x' }, { type: 'user', timestamp }]
    writeFileSync(join(claudeDir, '-w-proj', id + '.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  const backups = (): string[] => readdirSync(dir).filter((f) => f.startsWith('crafterm-state.backup-'))

  let { app, win } = await launchApp(dir, env)
  try {
    await test.step('rows are in date order, loaded terminals first in the status section', async () => {
      await expect.poll(() => rows(win), { timeout: 20_000 }).toEqual(expected())
      for (const title of ['Running early', 'Running late']) await expect(card(win, title)).not.toHaveClass(/crtree-unloaded/)
      for (const title of ['Waiting early', 'Waiting late']) await expect(card(win, title)).toHaveClass(/crtree-unloaded/)
    })

    await test.step('every node is saved with its date, and the old state is backed up once', async () => {
      await expect.poll(() => readState(dir)?.schemaVersion, { timeout: 10_000 }).toBe(5)
      const nodes = savedNodes(dir)
      expect(nodes).toHaveLength(flatten(TREE as SavedNode[]).length)
      expect(nodes.filter((n) => !((n.createdAt ?? 0) > 0)).map((n) => n.title ?? n.name)).toEqual([])
      for (const [title, day] of Object.entries(DAYS)) expect(savedTab(dir, title)?.createdAt, title).toBe(Date.parse(march(day)))
      expect(backups()).toHaveLength(1)
      expect(readFileSync(join(dir, backups()[0]), 'utf8')).toBe(oldState)
    })

    await test.step('a new terminal is the last one of its list', async () => {
      await win.locator('#new-tab').click()
      await expect.poll(() => rows(win), { timeout: 15_000 }).toEqual(expected({ free: [expect.any(String)] }))
      await expect(win.locator('#tab-list .crtree-card.crtree-active')).toHaveCount(1)
      const shown = await win.locator('#tab-list .crtree-card').evaluateAll((cards) => cards.map((c) => c.classList.contains('crtree-active')))
      const labels = (await rows(win)).filter((r) => !r.startsWith('# '))
      expect(shown.indexOf(true)).toBe(labels.indexOf('Free late') + 1)
    })

    const draggedInFolder = { free: [expect.any(String)], nested: ['Nested fourth', 'Nested first', 'Nested third', LOST] }
    const dragged = expected({ ...draggedInFolder, waiting: ['Waiting late', 'Waiting early'] })
    await test.step('a tab dragged before another one lands there, in a folder and in the status section', async () => {
      await dragBefore(win, 'Nested fourth', 'Nested first')
      await expect.poll(() => rows(win), { timeout: 5_000 }).toEqual(expected(draggedInFolder))
      await dragBefore(win, 'Waiting late', 'Waiting early')
      await expect.poll(() => rows(win), { timeout: 5_000 }).toEqual(dragged)
      await expect.poll(() => typeof savedTab(dir, 'Waiting late')?.orderAt, { timeout: 5_000 }).toBe('number')
    })

    await test.step('the dragged order survives a relaunch, without another backup', async () => {
      await app.close()
      ;({ app, win } = await launchApp(dir, env))
      await expect.poll(() => rows(win), { timeout: 20_000 }).toEqual(dragged)
      expect(backups()).toHaveLength(1)
    })
  } finally {
    await closeApp(app, dir)
  }
})
