// @vitest-environment jsdom
import type { Goal } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchActivityFieldValues: vi.fn(),
  fetchActivityTypeCatalog: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchCustomMetrics: vi.fn(),
  fetchMetricCatalog: vi.fn(),
  previewGoal: vi.fn(),
}))
vi.mock('../state/api', () => mocks)

import { NewGoalForm } from './NewGoalForm'

const strength = {
  data_schema: {
    fields: [
      {
        item_fields: [
          { is_categorical: true, name: 'exercise', type: 'string' },
          { name: 'reps', type: 'number' },
          { name: 'weight', type: 'number' },
        ],
        name: 'sets',
        type: 'list',
      },
    ],
  },
  display_category: 'exercise',
  display_name: 'Strength training',
  name: 'strength_training',
}
const running = { display_category: 'exercise', display_name: 'Running', name: 'running' }

const root = document.createElement('div')
const onCreate = vi.fn()
const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))))
const open = async (initialGoal?: Goal) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const form = h(NewGoalForm, { initialGoal, isSaving: false, onCancel: vi.fn(), onCreate })
  act(() => render(h(QueryClientProvider, { client }, form), root))
  await settle()
}
const control = <T extends HTMLElement = HTMLInputElement>(label: string) => {
  const id = [...root.querySelectorAll('label')].find((l) => l.textContent === label)?.htmlFor
  return id ? root.querySelector<T>(`[id="${id}"]`) : null
}
const labels = () => [...root.querySelectorAll('.goal-field label')].map((l) => l.textContent)
const choose = async (kind: string) => {
  const input = [...root.querySelectorAll('.new-goal-kind label')]
    .find((l) => l.textContent === kind)!
    .querySelector('input')!
  act(() => input.click())
  await settle()
}
const type = (label: string, value: string) =>
  act(() => {
    const input = control(label)!
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const select = async (label: string, value: string) => {
  act(() => {
    const input = control<HTMLSelectElement>(label)!
    input.value = value
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
}
const pick = async (label: string, option: string) => {
  act(() => control(label)!.focus())
  act(() => control(label)!.click())
  await settle()
  const item = [...root.querySelectorAll('.metric-picker-option')].find((o) =>
    o.textContent?.includes(option),
  )!
  act(() => void item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })))
  await settle()
}
const current = () => root.querySelector('.goal-current')?.textContent
const submit = () => act(() => root.querySelector<HTMLElement>('button[type="submit"]')!.click())

beforeEach(() => {
  document.body.append(root)
  mocks.fetchActivityFieldValues.mockResolvedValue({ values: [{ value: 'Bench Press' }] })
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([strength, running])
  mocks.fetchCustomMetrics.mockResolvedValue([])
  mocks.previewGoal.mockResolvedValue({ current: 3.2, title: 'Running', unit: 'per month' })
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('NewGoalForm', () => {
  it('says what the chosen kind of goal is', async () => {
    await open()
    expect(root.textContent).toContain('A total over a rolling window, such as steps in 7 days')
    await choose('Trend')
    expect(root.textContent).toContain('A moving average, such as runs per month')
  })

  it('keeps what was filled in for each kind', async () => {
    await open()
    type('Min', '70000')
    await choose('Trend')
    expect(control('Min')!.value).toBe('')
    await pick('Activity type', 'Running')
    type('Max', '9')
    await choose('Activity measure')
    type('Min', '100')

    await choose('Metric')
    expect(control('Min')!.value).toBe('70000')
    await choose('Trend')
    expect(control('Activity type')!.value).toBe('Running')
    expect(control('Max')!.value).toBe('9')
    await choose('Activity measure')
    expect(control('Min')!.value).toBe('100')
  })

  it('creates a trend goal', async () => {
    await open()
    await choose('Trend')
    expect(labels()).toEqual(['Source', 'Activity type', 'Aggregation', 'Per', 'Half-life', 'Min', 'Max'])
    await pick('Activity type', 'Running')
    await select('Per', 'weekly')
    await select('Half-life', '30')
    type('Min', '2')
    submit()
    expect(onCreate).toHaveBeenCalledWith({
      aggregation: 'count',
      display_period: 'weekly',
      goal_type: 'trend',
      half_life_days: 30,
      id: expect.any(String),
      min: 2,
      pattern: 'running',
      source_type: 'activity_type',
    })
  })

  it('does not offer to create an activity type', async () => {
    await open()
    await choose('Trend')
    act(() => control('Activity type')!.click())
    type('Activity type', 'jogging')
    expect(root.querySelector('.metric-picker-dropdown')!.textContent).toBe('No matching types')

    const failed = vi.fn((e: ErrorEvent) => e.preventDefault())
    window.addEventListener('error', failed)
    for (const key of ['ArrowDown', 'Enter']) {
      act(
        () =>
          void control('Activity type')!.dispatchEvent(
            new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }),
          ),
      )
    }
    window.removeEventListener('error', failed)
    expect(failed).not.toHaveBeenCalled()
    expect(onCreate).not.toHaveBeenCalled()
  })

  it('follows a measure of an exercise, whose trend has no period or aggregation', async () => {
    await open()
    await choose('Trend')
    await pick('Activity type', 'Strength training')
    await select('Measure', 'e1rm')
    expect(labels()).toEqual(['Source', 'Activity type', 'Measure', 'Exercise', 'Half-life', 'Min', 'Max'])
    expect(control<HTMLSelectElement>('Half-life')!.value).toBe('120')
    await select('Exercise', 'Bench Press')
    type('Min', '100')
    submit()
    expect(onCreate).toHaveBeenCalledWith({
      display_period: 'monthly',
      filter_field: 'sets.exercise',
      filter_value: 'Bench Press',
      goal_type: 'trend',
      half_life_days: 120,
      id: expect.any(String),
      measure: 'e1rm',
      min: 100,
      pattern: 'strength_training',
      source_type: 'activity_type',
    })
  })

  it('shows a goal on a screen time category as text, with another source to choose', async () => {
    await open({
      display_period: 'weekly',
      goal_type: 'trend',
      half_life_days: 20,
      id: 'g1',
      max: 5,
      pattern: 'Work > Dev',
      source_type: 'productivity_category',
    })
    expect(root.textContent).toContain('Work > Dev')
    expect(labels()).toEqual(['Source', 'Per', 'Half-life', 'Min', 'Max'])
    expect(control<HTMLSelectElement>('Half-life')!.value).toBe('20')
    await select('Source', 'metric')
    expect(labels()).toEqual(['Source', 'Metric', 'Aggregation', 'Per', 'Half-life', 'Min', 'Max'])
  })
})

describe('the current value', () => {
  it('is asked for once what to follow is chosen, and names the unit of the target', async () => {
    await open()
    await choose('Trend')
    mocks.previewGoal.mockClear()
    expect(current()).toBeUndefined()

    await pick('Activity type', 'Running')
    expect(current()).toBe('Current: …')
    await wait(450)
    await settle()
    expect(current()).toBe('Current: 3.2 per month')
    expect([...root.querySelectorAll('.unit')].map((u) => u.textContent)).toEqual(['per month', 'per month'])
    expect(mocks.previewGoal.mock.calls).toEqual([
      [
        {
          aggregation: 'count',
          display_period: 'monthly',
          goal_type: 'trend',
          half_life_days: 15,
          pattern: 'running',
          source_type: 'activity_type',
        },
      ],
    ])

    type('Min', '4')
    await wait(450)
    expect(mocks.previewGoal).toHaveBeenCalledTimes(1)
  })

  it('never shows the value of the definition before', async () => {
    mocks.previewGoal.mockResolvedValue({ current: 41_000, title: 'Steps', unit: 'count' })
    await open()
    expect(current()).toBe('Current: 41,000')
    type('Window', '')
    expect(current()).toBeUndefined()
    type('Window', '2w')
    expect(current()).toBe('Current: …')
    mocks.previewGoal.mockRejectedValue(new Error('No'))
    await wait(450)
    await settle()
    expect(current()).toBe('Current: not available')
    type('Window', '7d')
    expect(current()).toBe('Current: 41,000')
  })
})
