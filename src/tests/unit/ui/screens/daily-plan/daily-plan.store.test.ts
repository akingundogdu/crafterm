import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { DailyPlanTask, ProjectNode } from '@views/types/types'
import { shiftDays, ymd } from '@views/screens/daily-plan/task-helpers'

const today = ymd(new Date())

function task(id: string, date: string): DailyPlanTask {
  return {
    id,
    title: id,
    description: '',
    status: 'todo',
    priority: 'medium',
    date,
    order: 0,
    tagIds: [],
    projectId: null,
    createdAt: 0,
    updatedAt: 0
  } as DailyPlanTask
}

const tasks: DailyPlanTask[] = [
  task('today', today),
  task('two-days-ago', shiftDays(today, -2)),
  task('ten-days-ago', shiftDays(today, -10)),
  task('long-ago', shiftDays(today, -400))
]

vi.mock('@repositories', () => ({
  dailyTaskRepo: { getAll: () => tasks, upsert: vi.fn() },
  dailyTagRepo: { getAll: () => [] }
}))

// The store pulls the shared tag filter from the entry module, which drags in the
// whole board orchestration (overlays, commands, services). Stub it to the Set only.
vi.mock('@views/screens/daily-plan/daily-plan.entry', () => ({ tagFilter: new Set<string>() }))

const { state } = await import('@views/state/spine')
const { default: store, assignIssueKey } = await import('@views/screens/daily-plan/daily-plan.store')

describe('DailyPlanStore.scopedTasks', () => {
  beforeEach(() => {
    store.reload()
    store.setSelectedDate(today)
    store.setProjectFilter(null)
  })

  it('scopes to the selected day', () => {
    store.setRange('day')
    expect(store.scopedTasks.map((t) => t.id)).toEqual(['today'])
  })

  it('scopes to the last N days up to today', () => {
    store.setRange('3d')
    expect(store.scopedTasks.map((t) => t.id)).toEqual(['today', 'two-days-ago'])
    store.setRange('7d')
    expect(store.scopedTasks.map((t) => t.id)).toEqual(['today', 'two-days-ago'])
  })

  it('widens to two weeks and one month', () => {
    store.setRange('7d')
    expect(store.scopedTasks.map((t) => t.id)).toEqual(['today', 'two-days-ago'])
    store.setRange('14d')
    expect(store.scopedTasks.map((t) => t.id)).toEqual(['today', 'two-days-ago', 'ten-days-ago'])
    store.setRange('30d')
    expect(store.scopedTasks.map((t) => t.id)).toEqual(['today', 'two-days-ago', 'ten-days-ago'])
  })

  it('lists every task regardless of date for the all range', () => {
    store.setRange('all')
    expect(store.scopedTasks.map((t) => t.id)).toEqual(['today', 'two-days-ago', 'ten-days-ago', 'long-ago'])
  })
})

describe('assignIssueKey', () => {
  const keyed = (issueKey: string, isBoardKey?: boolean): DailyPlanTask => ({
    ...task(issueKey, today),
    issueKey,
    isBoardKey
  })
  const nextKey = (...others: DailyPlanTask[]): string | null => {
    tasks.splice(0, tasks.length, ...others)
    return assignIssueKey({ ...task('new', today), projectId: 'p1' })
  }

  beforeEach(() => {
    const project = { kind: 'project', id: 'p1', name: 'alpha', path: '/alpha', issueKeyPrefix: 'ALP', children: [] }
    state.tree = [project as unknown as ProjectNode]
  })

  it('counts on from the highest local key, also for data without the marker', () => {
    expect(nextKey()).toBe('ALP-1')
    expect(nextKey(keyed('ALP-3'), keyed('BET-9'))).toBe('ALP-4')
  })

  it('does not jump to the numbering of the PM board', () => {
    expect(nextKey(keyed('ALP-3'), keyed('ALP-412', true))).toBe('ALP-4')
  })

  it('does not give out a local key again after a board key replaced it', () => {
    const adopted = { ...keyed('ALP-412', true), localKey: 'ALP-4' }
    expect(nextKey(keyed('ALP-3'), adopted)).toBe('ALP-5')
  })

  it('skips every number that is taken, by a board key too', () => {
    expect(nextKey(keyed('ALP-3'), keyed('ALP-4', true), keyed('ALP-5', true), keyed('ALP-7', true))).toBe('ALP-6')
  })
})
