import { describe, it, expect } from 'vitest'
import { claudeLaunchFlags, effortsForModel, resolveEffort } from '@views/lib/claude-launch'

describe('claudeLaunchFlags', () => {
  it('is empty when nothing is set', () => {
    expect(claudeLaunchFlags({})).toBe('')
    expect(claudeLaunchFlags({ model: null, effort: null })).toBe('')
  })

  it('emits only the plan-mode flag in plan mode without a model or effort', () => {
    expect(claudeLaunchFlags({ isPlanMode: true })).toBe(' --permission-mode plan')
  })

  it('emits the model and effort flags, each with a leading space', () => {
    expect(claudeLaunchFlags({ model: 'opus', effort: 'high' })).toBe(' --model opus --effort high')
  })

  it('puts the plan flag first, then the model and effort', () => {
    expect(claudeLaunchFlags({ isPlanMode: true, model: 'opus', effort: 'high' })).toBe(
      ' --permission-mode plan --model opus --effort high'
    )
  })

  it('emits the model alone when the effort is Default', () => {
    expect(claudeLaunchFlags({ model: 'sonnet', effort: null })).toBe(' --model sonnet')
  })

  it('emits the effort alone when the model is Default', () => {
    expect(claudeLaunchFlags({ model: null, effort: 'max' })).toBe(' --effort max')
  })

  it('drops an effort the model does not accept', () => {
    expect(claudeLaunchFlags({ model: 'haiku', effort: 'max' })).toBe(' --model haiku')
    expect(claudeLaunchFlags({ model: 'sonnet', effort: 'max' })).toBe(' --model sonnet')
  })

  it('keeps max for opus and fable', () => {
    expect(claudeLaunchFlags({ model: 'opus', effort: 'max' })).toBe(' --model opus --effort max')
    expect(claudeLaunchFlags({ model: 'fable', effort: 'max' })).toBe(' --model fable --effort max')
  })

  it('never emits a value outside the allow-lists', () => {
    expect(claudeLaunchFlags({ model: 'opus; rm -rf ~', effort: 'high' })).toBe(' --effort high')
    expect(claudeLaunchFlags({ model: 'opus', effort: '$(whoami)' })).toBe(' --model opus')
    expect(claudeLaunchFlags({ model: 'gpt-4', effort: 'ultra' })).toBe('')
  })
})

describe('effortsForModel', () => {
  it('offers every effort for the Default model', () => {
    expect(effortsForModel(null)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })

  it('leaves max out for haiku and sonnet', () => {
    expect(effortsForModel('haiku')).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(effortsForModel('sonnet')).toEqual(['low', 'medium', 'high', 'xhigh'])
  })

  it('offers every effort for opus and fable', () => {
    expect(effortsForModel('opus')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(effortsForModel('fable')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })
})

describe('resolveEffort', () => {
  it('keeps an effort the model accepts', () => {
    expect(resolveEffort('opus', 'max')).toBe('max')
    expect(resolveEffort('sonnet', 'xhigh')).toBe('xhigh')
  })

  it('resets to Default when the model does not accept the effort', () => {
    expect(resolveEffort('sonnet', 'max')).toBeNull()
    expect(resolveEffort('haiku', 'max')).toBeNull()
  })

  it('keeps any effort when the model is Default', () => {
    expect(resolveEffort(null, 'max')).toBe('max')
  })

  it('stays Default when there is no effort', () => {
    expect(resolveEffort('opus', null)).toBeNull()
  })
})
