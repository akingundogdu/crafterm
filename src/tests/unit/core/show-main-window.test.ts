import { beforeEach, describe, it, expect, vi } from 'vitest'

const windows = vi.hoisted(() => [] as FakeWindow[])

interface FakeWindow {
  calls: string[]
  isMinimized: boolean
  close: () => void
}

vi.mock('electron', () => ({
  app: {},
  Menu: {},
  Notification: {},
  screen: {},
  BrowserWindow: class {
    webContents = { once: () => {} }
    private onClosed = (): void => {}
    private readonly state: FakeWindow = { calls: [], isMinimized: false, close: () => this.onClosed() }
    constructor() {
      windows.push(this.state)
    }
    on(event: string, fn: () => void): void {
      if (event === 'closed') this.onClosed = fn
    }
    isDestroyed = (): boolean => false
    isMinimized = (): boolean => this.state.isMinimized
    restore = (): void => void this.state.calls.push('restore')
    show = (): void => void this.state.calls.push('show')
    focus = (): void => void this.state.calls.push('focus')
    loadURL = (): void => {}
    loadFile = (): void => {}
  }
}))
vi.mock('@services/channels.main', () => ({ handle: () => {}, on: () => {}, emit: () => {}, Channel: {} }))
vi.mock('@core/services/terminal.manager/terminal.manager.service', () => ({}))
vi.mock('@core/windows/window-security', () => ({ hardenWindow: () => {} }))
vi.mock('@core/windows/window-paths', () => ({ preloadPath: () => '', rendererHtmlPath: () => '', RENDERER_HTML: {} }))

const { showMainWindow } = await import('@core/windows/index')

describe('showMainWindow', () => {
  beforeEach(() => {
    for (const window of windows.splice(0)) window.close()
  })

  it('opens a window when there is none, also after it was closed', () => {
    showMainWindow()
    expect(windows).toHaveLength(1)
    windows[0].close()
    showMainWindow()
    expect(windows).toHaveLength(2)
  })

  it('brings the open one to the front, out of the Dock if it is there', () => {
    showMainWindow()
    showMainWindow()
    windows[0].isMinimized = true
    showMainWindow()
    expect(windows.map((w) => w.calls)).toEqual([['show', 'focus', 'restore', 'show', 'focus']])
  })
})
