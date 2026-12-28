// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { promptConfirm, promptUnasked } from '@views/components/dialog/confirm'

const press = (key: string): void => {
  document.querySelector('.modal')?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
}
const buttons = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>('.modal-actions button')]
const OPTIONS = { title: 'T', message: 'M', confirmText: 'Always allow' }

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('promptConfirm', () => {
  it('has Enter confirm, and "Cancel" as the other button', async () => {
    const answer = promptConfirm(OPTIONS)
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(['Cancel', 'Always allow'])
    press('Enter')
    expect(await answer).toBe(true)
  })

  it('takes Escape for a no', async () => {
    const answer = promptConfirm(OPTIONS)
    press('Escape')
    expect(await answer).toBe(false)
  })
})

describe('promptUnasked', () => {
  let terminal: HTMLTextAreaElement
  beforeEach(async () => {
    vi.useFakeTimers()
    terminal = document.body.appendChild(document.createElement('textarea'))
    terminal.focus()
  })
  afterEach(() => void vi.useRealTimers())
  const ask = async (): Promise<Promise<boolean | null>[]> => {
    const answer = promptUnasked({ ...OPTIONS, cancelText: 'Not now' })
    await vi.advanceTimersByTimeAsync(1)
    return [answer]
  }

  it('takes nothing in the first second, and leaves the focus in the terminal', async () => {
    const [answer] = await ask()
    const isAnswered = vi.fn()
    void answer.then(isAnswered)
    expect(document.activeElement).toBe(terminal)
    for (const button of buttons()) button.click()
    press('Escape')
    press('Enter')
    document.querySelector('.modal-overlay')?.dispatchEvent(new MouseEvent('mousedown'))
    await vi.advanceTimersByTimeAsync(500)
    expect(isAnswered).not.toHaveBeenCalled()
  })

  it('waits longer while the user types', async () => {
    await ask()
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(800)
      terminal.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    }
    expect([document.activeElement === terminal, buttons()[1].disabled]).toEqual([true, true])
  })

  it.each([[0, false], [1, true]])('is answered by button %i after that, for the keyboard too', async (index, value) => {
    const [answer] = await ask()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(document.activeElement).toBe(document.querySelector('.modal'))
    press('Enter')
    expect(document.querySelector('.modal')).not.toBeNull()
    buttons()[index].click()
    expect(await answer).toBe(value)
  })

  it('is closed without an answer by Escape', async () => {
    const [answer] = await ask()
    await vi.advanceTimersByTimeAsync(1_000)
    press('Escape')
    expect(await answer).toBeNull()
  })
})
