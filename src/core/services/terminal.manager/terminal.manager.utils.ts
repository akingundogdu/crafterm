// What is known, from the keys alone, about the prompt of Claude Code in a pane. The keys are
// those of https://code.claude.com/docs/en/interactive-mode and /keybindings.
export interface PromptState {
  text: string // typed and not submitted, as far as it is known
  isUnknown: boolean // the prompt may hold more than `text`, or something else
  revision: number // grows with every key, so a caller can tell that nothing was typed since
  menusAt: number[] // when keys may have opened a menu, a dialog or an editor
  // When Enter was pressed with something in the prompt. It may have sent that, or opened a
  // command's menu, or answered a dialog that covers the prompt and leaves the text in it.
  entersAt: number[]
  // When Ctrl-C or Escape was pressed. Either leaves an empty prompt only while no turn runs:
  // during a turn it interrupts, and a draft stays or the last prompt comes back.
  idleNeededAt: number[]
  escapeAt: number | null // Escape, while it was the last key
  mayStash: boolean // Ctrl-S may have put text aside, which comes back after the next submit
  hasSelection: boolean // Ctrl-C may copy selected text instead of clearing
}

export function newPromptState(): PromptState {
  return {
    text: '',
    isUnknown: false,
    revision: 0,
    menusAt: [],
    entersAt: [],
    idleNeededAt: [],
    escapeAt: null,
    mayStash: false,
    hasSelection: false
  }
}

const DOUBLE_ESCAPE_MS = 2_000
const MENUS_KEPT = 50

// One key or terminal report: a bracketed paste, OSC/DCS, CSI, SS3, Alt+key, or a character.
const TOKEN =
  /\x1b\[200~[^]*?(?:\x1b\[201~|$)|\x1b[\]P][^]*?(?:\x07|\x1b\\|$)|\x1b\[M[^]{3}|\x1b\[[0-?]*[ -/]*[@-~]|\x1bO[^]|\x1b[^\x1b[\]OP]|[^]/gu

// The allowlist: what leaves the prompt as it is. Everything not named here or below counts
// as unknown text.
// - reports of the terminal: OSC and DCS answers, focus, device answers, cursor position;
// - mouse: wheel, motion and release;
// - Ctrl-L (redraw), Ctrl-T (task list), Shift+Tab (permission mode), Page Up and Page Down.
const UNCHANGED =
  /^(?:\x1b[\]P][^]*|\x1b\[[IO]|\x1b\[[?>=][^]*|\x1b\[\d*n|\x1b\[\d+;\d+R|\x1b\[[\d;]+t|\x1b\[<[\d;]+m|\x0c|\x14|\x1b\[Z|\x1b\[[56]~)$/
const MOUSE = /^\x1b\[(?:<(\d+);\d+;\d+M|M[^]{3})$/
const MOUSE_MOTION_OR_WHEEL = 32 | 64

// Ctrl-G and Ctrl-X (editor, chords), Ctrl-O (transcript), Ctrl-R (history search), Ctrl-]
// (artifact) and Alt+P (model list) open something that Ctrl-C closes without clearing.
const OPENER = /^(?:[\x07\x0f\x12\x18\x1d]|\x1bp)$/i
const LEFT = /^\x1b[[O]D$/

const isEmpty = (state: PromptState): boolean => state.text === '' && !state.isUnknown

function openMenu(state: PromptState, at: number): void {
  state.menusAt = [...state.menusAt, at].slice(-MENUS_KEPT)
}

function pressEnter(state: PromptState, at: number): void {
  if (state.text.endsWith('\\')) {
    state.isUnknown = true // a line break, not a submit
    return
  }
  if (!isEmpty(state) || state.idleNeededAt.length) state.entersAt = [...state.entersAt, at].slice(-MENUS_KEPT)
  state.text = ''
  state.isUnknown = state.mayStash
  state.mayStash = false
  state.idleNeededAt = []
}

function pressCharacter(state: PromptState, ch: string, isAfterEscape: boolean): void {
  // After Escape, vim mode reads letters as commands. Space on an empty prompt, or held down,
  // starts dictation.
  const isDictation = ch === ' ' && (state.text === '' || state.text.endsWith(' '))
  if (isAfterEscape || isDictation) state.isUnknown = true
  state.text += ch
}

// The state after one more write to the pane's pty. When unsure it reports unknown text or
// an open menu rather than an empty prompt. Unknown text stays unknown, whatever is deleted,
// until Enter submits it or Ctrl-C clears it.
export function nextPrompt(previous: PromptState, data: string, at: number): PromptState {
  const state = { ...previous }
  for (const [token] of data.matchAll(TOKEN)) {
    if (UNCHANGED.test(token)) continue
    const mouse = MOUSE.exec(token)
    if (mouse) {
      if (Number(mouse[1] ?? 0) & MOUSE_MOTION_OR_WHEEL) continue
      state.hasSelection = true
      if (isEmpty(state)) continue
      state.isUnknown = true // the click moved the cursor or picked a suggestion
      state.revision++
      continue
    }
    const { escapeAt } = state
    state.revision++
    state.escapeAt = null
    if (token === '\x1b') {
      state.idleNeededAt = [...state.idleNeededAt, at]
      if (escapeAt !== null && at - escapeAt <= DOUBLE_ESCAPE_MS) openMenu(state, at) // rewind
      else state.escapeAt = at
      continue
    }
    if (token === '\x03') {
      if (state.hasSelection) state.isUnknown ||= state.text !== ''
      else Object.assign(state, { text: '', isUnknown: false })
      state.idleNeededAt = [...(state.hasSelection ? state.idleNeededAt : []), at]
      continue
    }
    state.hasSelection = false
    if (token === '\r') pressEnter(state, at)
    else if (token === '\x7f' || token === '\b') state.text = [...state.text].slice(0, -1).join('')
    else if (token.length <= 2 && token >= ' ') pressCharacter(state, token, escapeAt !== null)
    else {
      // Left on an empty prompt leaves the session for the agent view.
      if (OPENER.test(token) || (LEFT.test(token) && isEmpty(state))) openMenu(state, at)
      if (token === '\x13') state.mayStash = true
      state.isUnknown = true
    }
  }
  return state
}
