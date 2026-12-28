// @vitest-environment happy-dom
import { beforeEach, describe, it, expect } from 'vitest'
import { promptConfirm } from '@views/components/dialog/confirm'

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

  it('takes only a click for a yes when the question says so', async () => {
    const answer = promptConfirm({ ...OPTIONS, cancelText: 'Not now', isClickOnly: true })
    expect(buttons()[0].textContent?.trim()).toBe('Not now')
    press('Enter')
    expect(document.querySelector('.modal')).not.toBeNull()
    expect(document.activeElement).not.toBe(buttons()[1])
    buttons()[1].click()
    expect(await answer).toBe(true)
  })

  it('takes Escape for a no', async () => {
    const answer = promptConfirm({ ...OPTIONS, isClickOnly: true })
    press('Escape')
    expect(await answer).toBe(false)
  })
})
