import { test, expect } from '@playwright/test'
import { homedir } from 'node:os'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { freshStateDir, launchApp, closeApp } from '../_harness.js'

// Lazy terminal loading: with the default rule, terminal tabs start unloaded (dimmed,
// no pane spawned) and a click loads one. With the rule off, everything loads at startup.
// HR-5: throwaway state dir.

function writeState(dir: string, state: Record<string, any>): void {
  writeFileSync(join(dir, 'crafterm-state.json'), JSON.stringify({ schemaVersion: 4, ...state }))
}
function terminalTab(title: string, stableId: string): Record<string, any> {
  return {
    kind: 'tab',
    title,
    titleLocked: true,
    color: null,
    pinned: false,
    status: 'idle',
    root: { type: 'leaf', stableId, cwd: homedir() }
  }
}
const row = (win: import('@playwright/test').Page, title: string) =>
  win.locator('.crtree-card', { hasText: title }).first()

test('lazy load: tabs start unloaded and a click loads only the clicked one', async () => {
  const dir = freshStateDir('crafterm-e2e-lazy-')
  writeState(dir, {
    tree: [
      terminalTab('Alpha Session', 'aaaaaaaa-bbbb-4ccc-8ddd-000000000101'),
      terminalTab('Beta Session', 'aaaaaaaa-bbbb-4ccc-8ddd-000000000102')
    ]
  })
  const { app, win } = await launchApp(dir)
  try {
    await expect(row(win, 'Alpha Session')).toBeVisible({ timeout: 12_000 })
    await expect(row(win, 'Beta Session')).toBeVisible()
    await expect(row(win, 'Alpha Session')).toHaveClass(/crtree-unloaded/)
    await expect(row(win, 'Beta Session')).toHaveClass(/crtree-unloaded/)
    await expect(win.locator('.pane-box')).toHaveCount(0)

    await row(win, 'Alpha Session').click()
    await expect(win.locator('.pane-box')).toHaveCount(1, { timeout: 15_000 })
    await expect(row(win, 'Alpha Session')).not.toHaveClass(/crtree-unloaded/)
    await expect(row(win, 'Beta Session')).toHaveClass(/crtree-unloaded/)
  } finally {
    await closeApp(app, dir)
  }
})

test('lazy load: the startup rule loads matching tabs and leaves the rest unloaded', async () => {
  const dir = freshStateDir('crafterm-e2e-lazy-')
  writeState(dir, {
    tree: [
      terminalTab('Epsilon Session', 'aaaaaaaa-bbbb-4ccc-8ddd-000000000105'),
      { ...terminalTab('Zeta Session', 'aaaaaaaa-bbbb-4ccc-8ddd-000000000106'), markedStatus: 'review' }
    ],
    lazyLoad: { enabled: true, loadAtStartup: ['none'] }
  })
  const { app, win } = await launchApp(dir)
  try {
    await expect(row(win, 'Epsilon Session')).toBeVisible({ timeout: 12_000 })
    await expect(row(win, 'Zeta Session')).toHaveClass(/crtree-unloaded/)
    await expect(row(win, 'Epsilon Session')).not.toHaveClass(/crtree-unloaded/)
    await expect(win.locator('.pane-box')).toHaveCount(0)
  } finally {
    await closeApp(app, dir)
  }
})

// The pane DOM only mounts for the selected tab, so the spawn itself is not visible
// here; the startup rule is covered by the unit tests. This checks that the rows are
// not dimmed and that a tab's terminal shows on click.
test('lazy load: with the rule disabled no terminal row is dimmed', async () => {
  const dir = freshStateDir('crafterm-e2e-lazy-')
  writeState(dir, {
    tree: [
      terminalTab('Gamma Session', 'aaaaaaaa-bbbb-4ccc-8ddd-000000000103'),
      terminalTab('Delta Session', 'aaaaaaaa-bbbb-4ccc-8ddd-000000000104')
    ],
    lazyLoad: { enabled: false, loadAtStartup: [] }
  })
  const { app, win } = await launchApp(dir)
  try {
    await expect(row(win, 'Gamma Session')).toBeVisible({ timeout: 12_000 })
    await expect(row(win, 'Gamma Session')).not.toHaveClass(/crtree-unloaded/)
    await expect(row(win, 'Delta Session')).not.toHaveClass(/crtree-unloaded/)
    await row(win, 'Gamma Session').click()
    await expect(win.locator('.pane-box')).toHaveCount(1, { timeout: 15_000 })
  } finally {
    await closeApp(app, dir)
  }
})
