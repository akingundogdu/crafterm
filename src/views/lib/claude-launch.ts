// The model and effort a Claude session starts with, as CLI flags. Pure and DOM-free:
// the composer picks them, and both launch paths in commands.ts build their flags here.

export const CLAUDE_MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const
export type ClaudeModel = (typeof CLAUDE_MODELS)[number]

export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number]

const EFFORTS_BY_MODEL: Record<ClaudeModel, readonly ClaudeEffort[]> = {
  fable: ['low', 'medium', 'high', 'xhigh', 'max'],
  opus: ['low', 'medium', 'high', 'xhigh', 'max'],
  sonnet: ['low', 'medium', 'high', 'xhigh'],
  haiku: ['low', 'medium', 'high', 'xhigh']
}

export function isClaudeModel(value: unknown): value is ClaudeModel {
  return typeof value === 'string' && (CLAUDE_MODELS as readonly string[]).includes(value)
}

export function isClaudeEffort(value: unknown): value is ClaudeEffort {
  return typeof value === 'string' && (CLAUDE_EFFORTS as readonly string[]).includes(value)
}

// The efforts a model accepts. The Default model (null) accepts every effort.
export function effortsForModel(model: ClaudeModel | null): readonly ClaudeEffort[] {
  return model ? EFFORTS_BY_MODEL[model] : CLAUDE_EFFORTS
}

// The effort to keep once the model is set: it stays when the model accepts it,
// otherwise it falls back to Default (null).
export function resolveEffort(model: ClaudeModel | null, effort: ClaudeEffort | null): ClaudeEffort | null {
  if (!effort) return null
  return effortsForModel(model).includes(effort) ? effort : null
}

export interface ClaudeLaunchOptions {
  isPlanMode?: boolean
  model?: string | null
  effort?: string | null
}

// The flags appended to `claude`, each with a leading space ('' when there are none).
// Only allow-listed values are emitted: an unknown model is dropped, and an effort is
// dropped when it is unknown or the model does not accept it. No free text reaches the
// shell command.
export function claudeLaunchFlags({ isPlanMode = false, model, effort }: ClaudeLaunchOptions): string {
  const validModel = isClaudeModel(model) ? model : null
  const validEffort = isClaudeEffort(effort) ? resolveEffort(validModel, effort) : null
  return [
    isPlanMode ? ' --permission-mode plan' : '',
    validModel ? ` --model ${validModel}` : '',
    validEffort ? ` --effort ${validEffort}` : ''
  ].join('')
}
