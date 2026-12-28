import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

const app = vi.hoisted(() => ({ isPackaged: true, requestSingleInstanceLock: vi.fn(), exit: vi.fn(), on: vi.fn() }))
const env = vi.hoisted(() => ({ isE2E: vi.fn() }))
vi.mock('electron', () => ({ app }))
vi.mock('@configs/environment-variables', () => ({ env }))

const { keepSingleInstance } = await import('@core/windows/single-instance')

beforeEach(() => {
  app.isPackaged = true
  env.isE2E.mockReturnValue(false)
  app.requestSingleInstanceLock.mockReturnValue(true)
})
afterEach(() => void vi.clearAllMocks())

describe('keepSingleInstance', () => {
  it('goes on as the first app, and hears of a second one', () => {
    const onSecond = vi.fn()
    keepSingleInstance(onSecond)
    expect(app.exit).not.toHaveBeenCalled()
    expect(app.on.mock.calls).toEqual([['second-instance', onSecond]])
  })

  it('ends as the second one', () => {
    app.requestSingleInstanceLock.mockReturnValue(false)
    keepSingleInstance(() => {})
    expect(app.exit.mock.calls).toEqual([[0]])
  })

  it.each([['dev', false, false], ['E2E', true, true]])('leaves a %s run alone', (_name, isPackaged, isE2E) => {
    app.isPackaged = isPackaged
    env.isE2E.mockReturnValue(isE2E)
    keepSingleInstance(() => {})
    expect(app.requestSingleInstanceLock).not.toHaveBeenCalled()
  })
})
