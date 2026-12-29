// @vitest-environment jsdom
import type { Goal } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' } },
  fetchActivityFieldValues: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchGoalsProgress: vi.fn(),
  fetchGoalStreaks: vi.fn(),
  fetchUserSettings: vi.fn(),
  requestErrorMessage: (error: Error) => error.message,
  updateUserSettings: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => mocks)

import { Goals } from './index'

const steps: Goal = { goal_type: 'metric', id: 'g1', metric: 'steps', min: 70000, window: '7d' }
const weight: Goal = { goal_type: 'metric', id: 'g2', max: 75, metric: 'weight', window: '1d' }

let stored: Goal[]
const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (address = '/goals') => {
  history.replaceState(null, '', address)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Goals, null))), root))
  await settle()
}
const buttonIn = (within: Element, text: string) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent === text)!
const opener = () => buttonIn(root, '+ New goal')
const panel = () => root.querySelector<HTMLElement>('.create-panel-body')!
const rows = () => [...root.querySelectorAll<HTMLElement>('.goal-row')]
const field = (within: Element, label: string) => {
  const id = [...within.querySelectorAll('label')].find((l) => l.textContent === label)!.htmlFor
  return within.querySelector<HTMLInputElement>(`[id="${id}"]`)!
}
const choice = (label: string) =>
  [...panel().querySelectorAll('.new-goal-kind label')]
    .find((l) => l.textContent === label)!
    .querySelector('input')!
const click = async (element: HTMLElement) => {
  act(() => element.click())
  await settle()
}
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    input.focus()
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const leave = async (input: HTMLInputElement) => {
  act(() => input.blur())
  await settle()
}

beforeEach(() => {
  document.body.append(root)
  stored = [steps, weight]
  mocks.fetchUserSettings.mockImplementation(async () => ({ goals: stored }))
  mocks.updateUserSettings.mockImplementation(async ({ goals }: { goals: Goal[] }) => {
    stored = goals
    return { goals }
  })
  mocks.fetchGoalsProgress.mockResolvedValue([])
  mocks.fetchGoalStreaks.mockResolvedValue([])
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([])
  mocks.fetchActivityFieldValues.mockResolvedValue({ values: [] })
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('Goals', () => {
  it('creates a goal from the top, after the goals there are when it is saved', async () => {
    await open()
    expect(panel().hidden).toBe(true)
    await click(opener())
    type(field(panel(), 'Max'), '12000')
    const addedElsewhere: Goal = { ...weight, id: 'g3' }
    stored = [...stored, addedElsewhere]
    await click(buttonIn(panel(), 'Create goal'))

    expect(mocks.updateUserSettings).toHaveBeenCalledTimes(1)
    expect(mocks.updateUserSettings.mock.lastCall![0].goals).toEqual([
      steps,
      weight,
      addedElsewhere,
      { goal_type: 'metric', id: expect.any(String), max: 12000, metric: 'steps', window: '7d' },
    ])
    expect(panel().hidden).toBe(true)
    expect(root.querySelector('[role="status"]')!.textContent).toBe('Goal created')
    expect(document.activeElement).toBe(opener())
    expect(rows()).toHaveLength(4)
  })

  it('does not create an invalid goal, and says why only once a field was left', async () => {
    await open()
    await click(opener())
    expect(buttonIn(panel(), 'Create goal').disabled).toBe(true)
    expect(panel().querySelector('[role="alert"]')).toBeNull()

    await leave(field(panel(), 'Min'))
    type(field(panel(), 'Min'), '')
    await leave(field(panel(), 'Min'))
    expect(panel().querySelector('[role="alert"]')!.textContent).toBe(
      'At least one of Min or Max is required',
    )

    type(field(panel(), 'Min'), '5')
    expect(panel().querySelector('[role="alert"]')).toBeNull()
    expect(buttonIn(panel(), 'Create goal').disabled).toBe(false)
    expect(mocks.updateUserSettings).not.toHaveBeenCalled()
  })

  it('shows the error below the buttons, so that leaving a field does not move them', async () => {
    await open()
    await click(opener())
    await leave(field(panel(), 'Min'))
    type(field(panel(), 'Min'), '')
    await leave(field(panel(), 'Min'))
    const alert = panel().querySelector('[role="alert"]')!
    const cancel = buttonIn(panel(), 'Cancel')
    expect(cancel.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('says that the goals could not be loaded', async () => {
    mocks.fetchUserSettings.mockRejectedValue(new Error('Server away'))
    await open()
    expect(root.textContent).toContain('Server away')
    expect(root.textContent).not.toContain('New goal')
  })

  it('offers an activity measure only when there is something to measure', async () => {
    await open()
    await click(opener())
    expect(choice('Activity measure').disabled).toBe(true)
    expect(choice('Activity measure').closest('label')!.title).toBe(
      'No activity type has list items to measure',
    )
  })

  it('opens with the trend goal a chart asked for, and cleans the address', async () => {
    await open('/goals?new=trend&source_type=activity_type&pattern=sauna&half_life_days=30&embed=1')
    expect(panel().hidden).toBe(false)
    expect(panel().querySelector('.trend-label')!.textContent).toBe('sauna (monthly)')
    expect(panel().querySelector('.new-goal-kind')).toBeNull()
    expect(document.activeElement).toBe(field(panel(), 'Min'))
    expect(location.pathname + location.search).toBe('/goals?range=30d&embed=1')

    type(field(panel(), 'Min'), '4')
    await click(buttonIn(panel(), 'Create goal'))
    expect(mocks.updateUserSettings.mock.lastCall![0].goals).toEqual([
      steps,
      weight,
      expect.objectContaining({ goal_type: 'trend', half_life_days: 30, min: 4, pattern: 'sauna' }),
    ])

    await click(opener())
    expect(choice('Metric').checked).toBe(true)
  })

  it('opens with the measure goal a chart asked for', async () => {
    await open('/goals?new=measure&activity_type=strength_training&measure=volume')
    expect(choice('Activity measure').checked).toBe(true)
    expect(field(panel(), 'Window').value).toBe('30d')
  })

  it('keeps the panel and what was typed when the save fails', async () => {
    mocks.updateUserSettings.mockRejectedValueOnce(new Error('The server said no'))
    await open()
    await click(opener())
    type(field(panel(), 'Min'), '5000')
    await click(buttonIn(panel(), 'Create goal'))
    expect(panel().hidden).toBe(false)
    expect(panel().querySelector('[role="alert"]')!.textContent).toBe('The server said no')
    expect(field(panel(), 'Min').value).toBe('5000')

    await click(buttonIn(panel(), 'Create goal'))
    expect(stored).toHaveLength(3)
    expect(panel().hidden).toBe(true)
  })

  it('keeps an edit in progress under Edit goals when a goal is created', async () => {
    await open()
    type(field(rows()[0], 'Min'), '')
    await click(opener())
    type(field(panel(), 'Min'), '5000')
    await click(buttonIn(panel(), 'Create goal'))
    expect(rows()).toHaveLength(3)
    expect(field(rows()[0], 'Min').value).toBe('')
    expect(stored[0]).toEqual(steps)
  })

  it('saves an edit of one goal without touching the others', async () => {
    await open()
    type(field(rows()[0], 'Min'), '')
    type(field(rows()[1], 'Max'), '80')
    await leave(field(rows()[1], 'Max'))
    expect(stored).toEqual([steps, { ...weight, max: 80 }])
  })

  it('deletes a goal', async () => {
    await open()
    await click(rows()[0].querySelector<HTMLElement>('.delete-goal-button')!)
    expect(stored).toEqual([weight])
  })

  it('saves a value that is changed back before its first save is answered', async () => {
    await open()
    let answer = () => {}
    const { goals } = await mocks.fetchUserSettings()
    mocks.fetchUserSettings.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve({ goals }))),
    )
    const max = field(rows()[1], 'Max')
    const before = max.value
    type(max, '80')
    await leave(max)
    type(max, before)
    await leave(max)
    await act(async () => answer())
    await settle()
    expect(mocks.updateUserSettings).toHaveBeenCalledTimes(2)
    expect(stored).toEqual([steps, weight])
    expect(field(rows()[1], 'Max').value).toBe(before)
  })
})
