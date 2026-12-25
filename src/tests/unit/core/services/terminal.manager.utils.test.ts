import { describe, it, expect } from 'vitest'
import { newPromptState, nextPrompt, type PromptState } from '@core/services/terminal.manager/terminal.manager.utils'

const press = (...writes: string[]): PromptState => writes.reduce((state, data) => nextPrompt(state, data, 1_000), newPromptState())
const isEmpty = ({ text, isUnknown }: PromptState): boolean => text === '' && !isUnknown

describe('nextPrompt', () => {
  it('collects typed text and forgets it on Enter and Ctrl-C', () => {
    expect(press('l', 's', ' ').text).toBe('ls ')
    expect(isEmpty(press('ls', '\r'))).toBe(true)
    expect(isEmpty(press('ls', '\x03'))).toBe(true)
    expect(press('ls\rcd').text).toBe('cd')
  })

  it('follows backspace, by whole characters', () => {
    expect(isEmpty(press('!', '\x7f'))).toBe(true)
    expect(press('a😀', '\b').text).toBe('a')
    expect(isEmpty(press('\x7f'))).toBe(true)
  })

  it.each([
    ['a paste and one Backspace', ['\x1b[200~ls -la\r\x1b[201~', '\x7f']],
    ['an earlier prompt and one Backspace', ['\x1b[A', '\x7f']],
    ['an earlier prompt in application mode', ['\x1bOA', '\b']],
    ['Ctrl-U and then Ctrl-Y', ['ls', '\x15', '\x19']],
    ['Ctrl-J, a line break', ['!ls', '\n']],
    ['a backslash before Enter, a line break', ['!ls\\', '\r']],
    ['Alt+Enter', ['!ls', '\x1b\r']],
    ['Shift+Enter as an escape sequence', ['!ls', '\x1b[27;2;13~', '\x7f', '\x7f', '\x7f']],
    ['Tab', ['\t']],
    ['Right, which accepts a suggested prompt', ['\x1b[C']],
    ['Right in application mode', ['\x1bOC']],
    ['End', ['\x1b[F']],
    ['Ctrl-E', ['\x05']],
    ['Ctrl-F', ['\x06']],
    ['Down', ['\x1b[B']],
    ['Ctrl-P', ['\x10']],
    ['Ctrl-R, the history search', ['\x12']],
    ['Ctrl-S, which brings a stash back', ['\x13']],
    ['Ctrl-S and a submitted prompt', ['a', '\x13', 'b', '\r']],
    ['Ctrl-V, an image', ['\x16']],
    ['an empty paste, an image too', ['\x1b[200~\x1b[201~']],
    ['Ctrl-_, undo', ['\x1f']],
    ['Space, which starts dictation', [' ', '\x7f']],
    ['a letter after Escape, a vim command', ['\x1b', 'p', '\x7f']],
    ['a click into typed text', ['a', '\x1b[<0;1;1M', '\x7f']],
    ['Ctrl-C while text is selected', ['a', '\x1b[<0;1;1M', '\x1b[<0;9;1m', '\x03']],
    ['a key nobody knows', ['\x1b[99~']]
  ])('H2: is not empty after %s', (_name, keys) => {
    expect(isEmpty(press(...keys))).toBe(false)
  })

  it('H2: is empty again once unknown text was submitted or cleared', () => {
    expect(isEmpty(press('\x1b[A', '\r'))).toBe(true)
    expect(isEmpty(press('\x1b[A', '\x03'))).toBe(true)
  })

  it.each([
    ['a command', ['/model', '\r']],
    ['a command after an answer to a dialog', ['1', '/model', '\r']],
    ['unknown text', ['\x1b[A', '\r']],
    ['a file mention, where Enter picks a file', ['see @src', '\r']],
    ['Escape twice', ['\x1b', '\x1b']],
    ['Ctrl-G', ['\x07']]
  ])('H3: may have opened a menu after %s', (_name, keys) => {
    const { menusAt, entersAt } = press(...keys, '\x03')
    expect([...menusAt, ...entersAt]).toContain(1_000)
  })

  it('H3: opens none with an ordinary prompt or a single Escape', () => {
    expect(press('fix a/b', '\r', '\x1b').menusAt).toEqual([])
    const late = nextPrompt(press('\x1b'), '\x1b', 10_000)
    expect(late.menusAt).toEqual([])
  })

  it('H2: tells when Ctrl-C and Escape were pressed, until the next submit', () => {
    expect(press('ls', '\x03').idleNeededAt).toEqual([1_000])
    expect(press('\x1b').idleNeededAt).toEqual([1_000])
    expect(press('ls', '\x03', 'go', '\r').idleNeededAt).toEqual([])
  })

  it('R1: tells when Enter was pressed with something in the prompt', () => {
    expect(press('!rm -r build', '\r').entersAt).toEqual([1_000])
    expect(press('\r').entersAt).toEqual([])
    expect(press('go\\', '\r').entersAt).toEqual([])
  })

  it('counts keys, but not reports of the terminal and keys that change no text', () => {
    const reports = ['\x1b[I', '\x1b[O', '\x1b[<35;1;1M', '\x1b[<64;1;1M', '\x1b[<0;1;1m', '\x1b[?1;2c', '\x1b[1;1R']
    const keys = ['\x1b]11;rgb:0/0/0\x1b\\', '\x1b[Z', '\x0c', '\x14', '\x1b[5~']
    expect(press(...reports, ...keys)).toEqual(newPromptState())
    expect(press('a', '\x7f').revision).toBe(2)
    expect(press('\x1b[200~abc\x1b[201~').revision).toBe(1)
  })
})
