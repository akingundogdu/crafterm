import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  install,
  uninstall,
  status,
  readSnapshots,
  removeSnapshot,
  type StatuslinePaths
} from '@services/statusline/statusline.service'

// Every test works in its own temp dir: the real ~/.claude is never touched.
const BRIDGE_TEMPLATE = join(process.cwd(), 'src/resources/runtime/templates/statusline-bridge.sh.tmpl')

let root: string
let paths: StatuslinePaths

function settingsObject(): Record<string, unknown> {
  return JSON.parse(readFileSync(paths.settingsPath, 'utf8')) as Record<string, unknown>
}

function writeSettings(value: unknown): void {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(paths.settingsPath, JSON.stringify(value, null, 2) + '\n')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'crafterm-statusline-'))
  paths = {
    settingsPath: join(root, '.claude', 'settings.json'),
    binDir: join(root, 'state', 'bin'),
    bridgeSource: BRIDGE_TEMPLATE
  }
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('statusline install / uninstall', () => {
  it('restores an existing statusLine (with padding) by value', () => {
    const original = {
      model: 'opus',
      statusLine: { type: 'command', command: '~/bin/my-statusline.sh', padding: 2 }
    }
    writeSettings(original)

    expect(install(paths)).toEqual({ ok: true })
    const installed = settingsObject().statusLine as Record<string, unknown>
    expect(installed.command).toBe(`sh "${join(paths.binDir, 'statusline-bridge.sh')}"`)
    expect(installed.type).toBe('command')
    expect(installed.padding).toBe(2)
    expect(status(paths)).toEqual({ installed: true, previousCommand: '~/bin/my-statusline.sh' })

    expect(uninstall(paths)).toEqual({ ok: true })
    expect(settingsObject()).toEqual(original)
    expect(status(paths)).toEqual({ installed: false, previousCommand: '~/bin/my-statusline.sh' })
  })

  it('removes the statusLine key again when none existed before', () => {
    writeSettings({ theme: 'dark' })

    expect(install(paths)).toEqual({ ok: true })
    expect(status(paths).installed).toBe(true)
    expect(status(paths).previousCommand).toBeNull()

    expect(uninstall(paths)).toEqual({ ok: true })
    expect(settingsObject()).toEqual({ theme: 'dark' })
    expect('statusLine' in settingsObject()).toBe(false)
  })

  it('creates the settings file when it did not exist, then removes the key on uninstall', () => {
    expect(install(paths)).toEqual({ ok: true })
    expect(status(paths).installed).toBe(true)
    expect(uninstall(paths)).toEqual({ ok: true })
    expect('statusLine' in settingsObject()).toBe(false)
  })

  it('is idempotent and keeps the first backup and saved previous command', () => {
    const original = { statusLine: { type: 'command', command: 'first-cmd' } }
    writeSettings(original)
    expect(install(paths)).toEqual({ ok: true })
    const backupAfterFirst = readFileSync(paths.settingsPath + '.crafterm-backup', 'utf8')

    expect(install(paths)).toEqual({ ok: true })
    expect(readFileSync(paths.settingsPath + '.crafterm-backup', 'utf8')).toBe(backupAfterFirst)
    expect(JSON.parse(backupAfterFirst)).toEqual(original)
    expect(status(paths).previousCommand).toBe('first-cmd')

    expect(uninstall(paths)).toEqual({ ok: true })
    expect(settingsObject()).toEqual(original)
  })

  it('refuses malformed settings JSON and writes nothing', () => {
    mkdirSync(join(root, '.claude'), { recursive: true })
    const broken = '{ "hooks": { oops'
    writeFileSync(paths.settingsPath, broken)

    const result = install(paths)
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
    expect(readFileSync(paths.settingsPath, 'utf8')).toBe(broken)
    expect(existsSync(paths.binDir)).toBe(false)
    expect(existsSync(paths.settingsPath + '.crafterm-backup')).toBe(false)

    expect(uninstall(paths).ok).toBe(false)
    expect(readFileSync(paths.settingsPath, 'utf8')).toBe(broken)
  })

  it('keeps every other settings key untouched', () => {
    const hooks = { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'x' }] }] }
    writeSettings({ hooks, env: { FOO: '1' }, statusLine: { type: 'command', command: 'old' } })

    expect(install(paths)).toEqual({ ok: true })
    const after = settingsObject()
    expect(after.hooks).toEqual(hooks)
    expect(after.env).toEqual({ FOO: '1' })

    expect(uninstall(paths)).toEqual({ ok: true })
    expect(settingsObject()).toEqual({ hooks, env: { FOO: '1' }, statusLine: { type: 'command', command: 'old' } })
  })

  it('writes the bridge script executable', () => {
    writeSettings({})
    expect(install(paths)).toEqual({ ok: true })
    const mode = statSync(join(paths.binDir, 'statusline-bridge.sh')).mode
    expect(mode & 0o111).not.toBe(0)
  })

  it('uninstall does nothing when the statusLine is not ours', () => {
    const other = { statusLine: { type: 'command', command: 'mine' } }
    writeSettings(other)
    expect(uninstall(paths)).toEqual({ ok: true })
    expect(settingsObject()).toEqual(other)
  })
})

describe('statusline snapshots on disk', () => {
  it('reads valid pane files and skips missing or invalid ones', () => {
    const ctx = join(root, 'claude-ctx')
    mkdirSync(ctx, { recursive: true })
    writeFileSync(join(ctx, 'pane-a.json'), JSON.stringify({ context_window: { used_percentage: 61 } }))
    writeFileSync(join(ctx, 'pane-b.json'), '{ not json')

    const out = readSnapshots(ctx, ['pane-a', 'pane-b', 'pane-missing', '../escape'])
    expect(Object.keys(out)).toEqual(['pane-a'])
    expect(out['pane-a'].contextPercent).toBe(61)
    expect(out['pane-a'].updatedAt).toBeGreaterThan(0)
  })

  it('removes a pane file and ignores a missing one', () => {
    const ctx = join(root, 'claude-ctx')
    mkdirSync(ctx, { recursive: true })
    writeFileSync(join(ctx, 'pane-a.json'), '{}')
    removeSnapshot(ctx, 'pane-a')
    expect(existsSync(join(ctx, 'pane-a.json'))).toBe(false)
    expect(() => removeSnapshot(ctx, 'pane-a')).not.toThrow()
  })
})
