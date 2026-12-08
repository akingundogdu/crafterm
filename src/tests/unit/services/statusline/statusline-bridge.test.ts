import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Runs the real bridge script (copied from its template into a temp bin dir) with sh.
const BRIDGE_TEMPLATE = join(process.cwd(), 'src/resources/runtime/templates/statusline-bridge.sh.tmpl')
const INPUT =
  '{"model":{"id":"claude-opus","display_name":"Opus 4.7"},"effort":{"level":"high"},' +
  '"context_window":{"used_percentage":22},"workspace":{"current_dir":"/nonexistent-crafterm-dir"}}\n'

let root: string
let binDir: string
let ctxDir: string

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.CRAFTERM_CTX_DIR
  delete env.CRAFTERM_PANE_ID
  return env
}

function runBridge(env: NodeJS.ProcessEnv, input: string): { stdout: string; status: number | null } {
  const result = spawnSync('sh', [join(binDir, 'statusline-bridge.sh')], { input, env, encoding: 'utf8' })
  return { stdout: result.stdout, status: result.status }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'crafterm-bridge-'))
  binDir = join(root, 'bin')
  ctxDir = join(root, 'claude-ctx')
  mkdirSync(binDir, { recursive: true })
  copyFileSync(BRIDGE_TEMPLATE, join(binDir, 'statusline-bridge.sh'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('statusline bridge script', () => {
  it('stores the input as the pane json file', () => {
    runBridge({ ...baseEnv(), CRAFTERM_CTX_DIR: ctxDir, CRAFTERM_PANE_ID: 'p1' }, INPUT)
    expect(readFileSync(join(ctxDir, 'p1.json'), 'utf8')).toBe(INPUT)
    // No temp file is left behind next to the pane file.
    expect(readdirSync(ctxDir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('passes the input through to the previous statusline command unchanged', () => {
    writeFileSync(join(binDir, 'statusline-previous-command'), 'cat')
    const { stdout, status } = runBridge({ ...baseEnv(), CRAFTERM_CTX_DIR: ctxDir, CRAFTERM_PANE_ID: 'p2' }, INPUT)
    expect(status).toBe(0)
    expect(stdout).toBe(INPUT)
    expect(readFileSync(join(ctxDir, 'p2.json'), 'utf8')).toBe(INPUT)
  })

  it('prints the default line with model and context when there is no previous command', () => {
    const { stdout, status } = runBridge({ ...baseEnv(), CRAFTERM_CTX_DIR: ctxDir, CRAFTERM_PANE_ID: 'p3' }, INPUT)
    expect(status).toBe(0)
    expect(stdout).toContain('Opus 4.7')
    expect(stdout).toContain('ctx 22%')
    expect(stdout.trim()).toBe('Opus 4.7 · ctx 22%')
  })

  it('writes nothing when the pane env vars are not set', () => {
    const { status } = runBridge(baseEnv(), INPUT)
    expect(status).toBe(0)
    expect(existsSync(ctxDir)).toBe(false)
  })
})
