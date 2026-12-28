import { Component } from '@geajs/core'
import { createOverlay } from '../overlay/overlay'
import '../modal/modal.css'

// Self-contained (§2.7) yes/no confirmation modal. Resolves true if confirmed,
// false on cancel / backdrop / Escape. Byte-faithful to the legacy promptConfirm:
// `.modal-overlay > .modal.modal-prompt` with `h2 → message → actions(Cancel +
// primary confirm)`, modal-scoped Enter=confirm / Escape=cancel, and the confirm
// button focused. The backdrop is built by the @views overlay primitive.
export interface PromptConfirmOptions {
  title: string
  message: string
  confirmText?: string
  cancelText?: string
}

// A question that comes up by itself takes no answer until the user has pressed no key for this
// long, and leaves the focus where it is until then.
const SETTLE_MS = 1_000

// Static per open (props via constructor fields, no store): a gea Component only
// populates `this.props` when rendered from a parent template, not from a manual
// `new X()`. The confirm button is focused in onAfterRender (fires after the
// overlay is mounted into <body>, so focus lands).
class ConfirmModal extends Component {
  private readonly title: string
  private readonly message: string
  private readonly confirmText: string
  private readonly cancelText: string
  private readonly isUnasked: boolean
  private readonly onResult: (value: boolean | null) => void
  private confirmBtn: HTMLButtonElement | null = null
  private cancelBtn: HTMLButtonElement | null = null
  private settleTimer = 0

  constructor(opts: {
    title: string
    message: string
    confirmText: string
    cancelText: string
    isUnasked: boolean
    onResult: (value: boolean | null) => void
  }) {
    super()
    this.title = opts.title
    this.message = opts.message
    this.confirmText = opts.confirmText
    this.cancelText = opts.cancelText
    this.isUnasked = opts.isUnasked
    this.onResult = opts.onResult
  }

  onAfterRender(): void {
    if (!this.isUnasked) return this.confirmBtn?.focus()
    if (this.settleTimer) return
    this.setAnswerable(false)
    window.addEventListener('keydown', this.settle, true)
    this.settle()
  }

  private setAnswerable(isAnswerable: boolean): void {
    for (const button of [this.confirmBtn, this.cancelBtn]) if (button) button.disabled = !isAnswerable
  }

  private settle = (): void => {
    clearTimeout(this.settleTimer)
    this.settleTimer = window.setTimeout(() => {
      this.stop()
      this.setAnswerable(true)
      // Not a button: Enter and Space need a Tab first.
      this.confirmBtn?.closest<HTMLElement>('.modal')?.focus()
    }, SETTLE_MS)
  }

  stop(): void {
    clearTimeout(this.settleTimer)
    window.removeEventListener('keydown', this.settle, true)
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    e.stopPropagation()
    if (e.key === 'Enter' && !this.isUnasked) this.onResult(true)
    else if (e.key === 'Escape' && !this.confirmBtn?.disabled) this.onResult(null)
  }

  template() {
    return (
      <div class="modal modal-prompt" tabIndex={-1} onKeyDown={this.onKeyDown}>
        <h2>{this.title}</h2>
        <div class="modal-confirm-message">{this.message}</div>
        <div class="modal-actions">
          <button ref={this.cancelBtn} onClick={() => this.onResult(false)}>{this.cancelText}</button>
          <button ref={this.confirmBtn} class="button-primary" onClick={() => this.onResult(true)}>
            {this.confirmText}
          </button>
        </div>
      </div>
    )
  }
}

function open(opts: PromptConfirmOptions, isUnasked: boolean): Promise<boolean | null> {
  return new Promise((resolve) => {
    const ov = createOverlay({ closeOnBackdrop: !isUnasked })
    let done = false
    const close = (value: boolean | null): void => {
      if (done) return
      done = true
      modal.stop()
      ov.close()
      resolve(value)
    }
    const modal = new ConfirmModal({
      title: opts.title,
      message: opts.message,
      confirmText: opts.confirmText ?? 'OK',
      cancelText: opts.cancelText ?? 'Cancel',
      isUnasked,
      onResult: close
    })
    ov.onClose(() => close(null))
    modal.render(ov.overlay)
    ov.mount()
  })
}

export async function promptConfirm(opts: PromptConfirmOptions): Promise<boolean> {
  return (await open(opts, false)) === true
}

// For a question that comes up while the user may be typing: only a button answers it, not a key
// meant for something else. Resolves null when it is closed with Escape, so without an answer.
export function promptUnasked(opts: PromptConfirmOptions): Promise<boolean | null> {
  return open(opts, true)
}
