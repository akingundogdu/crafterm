import { Store } from '@geajs/core'
import composerStore from './agent-composer.store'
import {
  CLAUDE_MODELS,
  effortsForModel,
  isClaudeEffort,
  isClaudeModel,
  type ClaudeEffort,
  type ClaudeModel
} from '@views/lib/claude-launch'

// Non-view module for the composer's model + effort pickers and the Ultrathink toggle.
// The choices live in the composer store (submit() launches with them); this store only
// reads them, turns the select values back into typed choices, and owns the labels.

export interface ComposerModelOption {
  value: string
  label: string
}

// The option value that stands for "Default" (no flag) in both selects.
export const DEFAULT_CHOICE = ''
const DEFAULT_LABEL = 'Default'

const MODEL_LABELS: Record<ClaudeModel, string> = {
  fable: 'Fable',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku'
}

const EFFORT_LABELS: Record<ClaudeEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Xhigh',
  max: 'Max'
}

export const MODEL_TITLE = 'Model the Claude session runs on'
export const EFFORT_TITLE = 'Effort the Claude session reasons with'
export const ULTRATHINK_LABEL = 'Ultrathink'
export const ULTRATHINK_TITLE = 'Start the prompt with "ultrathink"'

class ComposerModelStore extends Store {
  get model(): ClaudeModel | null {
    return composerStore.model
  }

  get effort(): ClaudeEffort | null {
    return composerStore.effort
  }

  get isUltrathink(): boolean {
    return composerStore.isUltrathink
  }

  get modelOptions(): ComposerModelOption[] {
    return [
      { value: DEFAULT_CHOICE, label: DEFAULT_LABEL },
      ...CLAUDE_MODELS.map((model) => ({ value: model, label: MODEL_LABELS[model] }))
    ]
  }

  // Only the efforts the chosen model accepts.
  get effortOptions(): ComposerModelOption[] {
    return [
      { value: DEFAULT_CHOICE, label: DEFAULT_LABEL },
      ...effortsForModel(composerStore.model).map((effort) => ({ value: effort, label: EFFORT_LABELS[effort] }))
    ]
  }

  pickModel(value: string): void {
    composerStore.setModel(isClaudeModel(value) ? value : null)
  }

  pickEffort(value: string): void {
    composerStore.setEffort(isClaudeEffort(value) ? value : null)
  }

  toggleUltrathink(): void {
    composerStore.toggleUltrathink()
  }
}

const store = new ComposerModelStore()
export default store
