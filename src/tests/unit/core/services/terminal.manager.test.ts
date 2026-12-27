import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Capture the onData/onExit callbacks node-pty would invoke, plus spies for the
// process control methods, so we can assert the manager's bookkeeping.
interface FakePty {
  onData: ReturnType<typeof vi.fn>
  onExit: ReturnType<typeof vi.fn>
  write: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  kill: ReturnType<typeof vi.fn>
  pid: number
  process: string
  emitExit: () => void
}

const spawned: FakePty[] = []

vi.mock('node-pty', () => ({
  spawn: vi.fn(() => {
    const exitCbs: Array<() => void> = []
    const p: FakePty = {
      onData: vi.fn(),
      onExit: vi.fn((cb: () => void) => {
        exitCbs.push(cb)
      }),
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      pid: 1234,
      process: 'zsh',
      emitExit: () => exitCbs.forEach((cb) => cb())
    }
    spawned.push(p)
    return p
  })
}))

import * as pty from 'node-pty'
import * as terminal from '@core/services/terminal.manager/terminal.manager.service'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyWc = any

function fakeSender(): { send: ReturnType<typeof vi.fn>; isDestroyed: () => boolean } {
  return { send: vi.fn(), isDestroyed: () => false }
}

// Track the panes a test opens so afterEach can clear the manager's module-level
// registry — otherwise leftover ptys leak into the drain test and hang it.
const opened: string[] = []
function mk(sender = fakeSender()): { id: string; sender: ReturnType<typeof fakeSender> } {
  const id = terminal.create(sender as AnyWc, {})
  opened.push(id)
  return { id, sender }
}

beforeEach(() => {
  spawned.length = 0
})

afterEach(() => {
  for (const id of opened.splice(0)) terminal.kill(id)
})

describe('terminal.manager bookkeeping', () => {
  it('create registers the pane and routes output to its owning window', () => {
    const { id, sender } = mk()
    expect(terminal.has(id)).toBe(true)
    expect(terminal.get(id)).toBe(spawned[spawned.length - 1] as unknown)

    terminal.sendToOwner(id, 'pty:data', { id, data: 'hi' })
    expect(sender.send).toHaveBeenCalledWith('pty:data', { id, data: 'hi' })
  })

  it('points every pane at the PM ticket link dir, beside the waiting dir', () => {
    mk()
    const env = vi.mocked(pty.spawn).mock.lastCall?.[2]?.env ?? {}
    expect(env.CRAFTERM_PM_TICKET_DIR).toBe(`${process.env.CRAFTERM_STATE_DIR}/pm-ticket`)
    expect(env.CRAFTERM_WAITING_DIR).toBe(`${process.env.CRAFTERM_STATE_DIR}/claude-waiting`)
  })

  it('points every pane at the dir in which its session can ask to be closed', () => {
    mk()
    const env = vi.mocked(pty.spawn).mock.lastCall?.[2]?.env ?? {}
    expect(env.CRAFTERM_SESSION_CLOSE_DIR).toBe(`${process.env.CRAFTERM_STATE_DIR}/session-close`)
  })

  it('knows whether something runs in the shell of a pane', () => {
    opened.push(terminal.create(fakeSender() as AnyWc, { shell: '/bin/zsh', env: { CRAFTERM_PANE_ID: 'stable-busy' } }))
    const p = spawned[spawned.length - 1]
    for (const [name, isBusy] of [['zsh', false], ['-zsh', false], ['/bin/zsh', false], ['node', true], ['claude', true], ['bash', true]] as const) {
      p.process = name
      expect(terminal.isPaneBusy('stable-busy')).toBe(isBusy)
    }
    expect(terminal.isPaneBusy('unknown')).toBe(false)
  })

  it('points every pane at the socket of the permission hook', () => {
    mk()
    const env = vi.mocked(pty.spawn).mock.lastCall?.[2]?.env ?? {}
    expect(env.CRAFTERM_PERMISSION_SOCKET).toBe(`${process.env.CRAFTERM_STATE_DIR}/run/permission.sock`)
  })

  it('write/resize delegate to the underlying pty', () => {
    const { id } = mk()
    const p = spawned[spawned.length - 1]

    terminal.write(id, 'ls\n')
    expect(p.write).toHaveBeenCalledWith('ls\n')

    terminal.resize(id, 120, 40)
    expect(p.resize).toHaveBeenCalledWith(120, 40)
  })

  it('kill stops the pty and drops it from the registry', () => {
    const { id } = mk()
    const p = spawned[spawned.length - 1]

    terminal.kill(id)
    expect(p.kill).toHaveBeenCalled()
    expect(terminal.has(id)).toBe(false)
    expect(terminal.get(id)).toBeUndefined()
  })

  it('a pty exiting on its own removes it from the registry', () => {
    const { id } = mk()
    const p = spawned[spawned.length - 1]

    expect(terminal.has(id)).toBe(true)
    p.emitExit()
    expect(terminal.has(id)).toBe(false)
  })

  it('adopt re-points an existing pane to a new owner; unknown ids are ignored', () => {
    const { id, sender: owner1 } = mk()

    const owner2 = fakeSender()
    terminal.adopt(id, owner2 as AnyWc)
    terminal.sendToOwner(id, 'pty:data', { id, data: 'x' })
    expect(owner2.send).toHaveBeenCalledWith('pty:data', { id, data: 'x' })
    expect(owner1.send).not.toHaveBeenCalled()

    const owner3 = fakeSender()
    terminal.adopt('does-not-exist', owner3 as AnyWc)
    expect(terminal.has('does-not-exist')).toBe(false)
  })

  it('sendToOwner falls back to the main window when no owner is registered', () => {
    const mainWc = { send: vi.fn(), isDestroyed: () => false }
    const mainWindow = { isDestroyed: () => false, webContents: mainWc }
    terminal.init({
      getMainWindow: () => mainWindow as AnyWc,
      isShellIntegrationReady: () => false,
      getZdotDir: () => ''
    })

    terminal.sendToOwner('orphan-id', 'pty:data', { id: 'orphan-id', data: 'y' })
    expect(mainWc.send).toHaveBeenCalledWith('pty:data', { id: 'orphan-id', data: 'y' })
  })

  it('sendOutput mirrors a popped-out pane to the main window, but never doubles a docked one', () => {
    const mainWc = { id: 1, send: vi.fn(), isDestroyed: () => false }
    const mainWindow = { isDestroyed: () => false, webContents: mainWc }
    terminal.init({
      getMainWindow: () => mainWindow as AnyWc,
      isShellIntegrationReady: () => false,
      getZdotDir: () => ''
    })

    const { id: docked } = mk(mainWc)
    terminal.sendOutput(docked, 'a')
    expect(mainWc.send).toHaveBeenCalledTimes(1)

    const { id: popped } = mk(mainWc)
    const popoutWc = { id: 2, send: vi.fn(), isDestroyed: () => false }
    terminal.adopt(popped, popoutWc as AnyWc)
    terminal.sendOutput(popped, 'b')
    expect(popoutWc.send).toHaveBeenCalledWith('pty:data', { id: popped, data: 'b' })
    expect(mainWc.send).toHaveBeenLastCalledWith('pty:data', { id: popped, data: 'b' })
    expect(mainWc.send).toHaveBeenCalledTimes(2)
  })

  it('resize tells the main window the new grid only while the pane is popped out', () => {
    const mainWc = { id: 1, send: vi.fn(), isDestroyed: () => false }
    const mainWindow = { isDestroyed: () => false, webContents: mainWc }
    terminal.init({
      getMainWindow: () => mainWindow as AnyWc,
      isShellIntegrationReady: () => false,
      getZdotDir: () => ''
    })
    const { id } = mk(mainWc)

    terminal.resize(id, 100, 30)
    expect(mainWc.send).not.toHaveBeenCalled()

    terminal.setPopout(id, {} as AnyWc)
    terminal.resize(id, 90, 25)
    expect(mainWc.send).toHaveBeenCalledWith('popout:resized', { id, cols: 90, rows: 25 })
    terminal.deletePopout(id)
  })

  it('gives main the terminal of a pane by its stable id, until the pane is gone', () => {
    const id = terminal.create(fakeSender() as AnyWc, { env: { CRAFTERM_PANE_ID: 'stable-1' } })
    opened.push(id)
    const p = spawned[spawned.length - 1]
    const pane = terminal.terminalOfPane('stable-1')
    expect(terminal.terminalOfPane('stable-2')).toBeNull()

    expect(pane?.foreground()).toBe('zsh')
    p.process = 'claude'
    expect(pane?.foreground()).toBe('claude')

    terminal.write(id, 'dra')
    pane?.write('ft')
    expect(pane?.prompt()).toMatchObject({ text: 'draft', isUnknown: false })
    expect(p.write).toHaveBeenLastCalledWith('ft')

    p.emitExit()
    expect(pane?.foreground()).toBeNull()
    expect(terminal.terminalOfPane('stable-1')).toBeNull()
  })

  it('reports draining from the first kill until a new pane starts', async () => {
    mk()
    expect(terminal.isDraining()).toBe(false)
    const drained = terminal.drain()
    expect(terminal.isDraining()).toBe(true)
    spawned[spawned.length - 1].emitExit()
    await drained
    expect(terminal.isDraining()).toBe(true)
    mk()
    expect(terminal.isDraining()).toBe(false)
  })

  it('drain resolves once every pty has exited', async () => {
    mk()
    const p = spawned[spawned.length - 1]

    const drained = terminal.drain()
    // drain calls kill() then awaits onExit; fire the exit it registered.
    expect(p.kill).toHaveBeenCalled()
    p.emitExit()
    await expect(drained).resolves.toBeUndefined()
  })
})
