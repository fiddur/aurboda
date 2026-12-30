// @vitest-environment jsdom
import type { Goal, TrendGoal } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' } },
  fetchActivityFieldValues: vi.fn(),
  fetchActivityTypeCatalog: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchCustomMetrics: vi.fn(),
  fetchGoalHistory: vi.fn(),
  fetchGoalsProgress: vi.fn(),
  fetchGoalStreaks: vi.fn(),
  fetchMetricCatalog: vi.fn(),
  fetchUserSettings: vi.fn(),
  previewGoal: vi.fn(),
  requestErrorMessage: (error: Error) => error.message,
  updateUserSettings: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => mocks)

import { Goals } from './index'

const steps: Goal = { goal_type: 'metric', id: 'g1', metric: 'steps', min: 70000, window: '7d' }
const weight: Goal = { goal_type: 'metric', id: 'g2', max: 75, metric: 'weight', window: '1d' }
const sauna: TrendGoal = {
  aggregation: 'count',
  display_period: 'monthly',
  goal_type: 'trend',
  half_life_days: 30,
  id: 'g3',
  min: 4,
  pattern: 'sauna',
  source_type: 'activity_type',
}

let stored: Goal[]
const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
let client: QueryClient
const open = async (address = '/goals') => {
  history.replaceState(null, '', address)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Goals, null))), root))
  await settle()
}
const buttonIn = (within: Element, text: string) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent === text)!
const opener = () => buttonIn(root, '+ New goal')
const panel = () => root.querySelector<HTMLElement>('.create-panel-body')!
const cards = () => [...root.querySelectorAll<HTMLElement>('.goal-item')]
const labels = () => cards().map((card) => card.querySelector('.goal-label')!.textContent)
const named = (name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
const editor = (label: string) => root.querySelector<HTMLFormElement>(`form[aria-label="Edit ${label}"]`)!
const alertIn = (within: Element) => within.querySelector('[role="alert"]')?.textContent
const status = () => root.querySelector('[role="status"]')!.textContent
const press = (element: Element, key: string) =>
  act(
    () => void element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key })),
  )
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
  mocks.fetchCustomMetrics.mockResolvedValue([])
  mocks.previewGoal.mockResolvedValue({ current: 3.2, title: 'Sauna', unit: 'per month' })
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
    expect(cards()).toHaveLength(4)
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
    expect(choice('Trend').checked).toBe(true)
    expect(document.activeElement).toBe(choice('Trend'))
    expect(field(panel(), 'Activity type').value).toBe('Sauna')
    expect(field(panel(), 'Half-life').value).toBe('30')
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

  it('creates a trend goal from the top', async () => {
    mocks.fetchActivityTypeDefinitions.mockResolvedValue([
      { display_category: 'wellness', display_name: 'Sauna', name: 'sauna' },
    ])
    await open()
    await click(opener())
    await click(choice('Trend'))
    act(() => field(panel(), 'Activity type').click())
    await settle()
    act(
      () =>
        void panel()
          .querySelector('.metric-picker-option')!
          .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
    )
    type(field(panel(), 'Min'), '4')
    await click(buttonIn(panel(), 'Create goal'))
    expect(stored.at(-1)).toEqual({ ...sauna, half_life_days: 15, id: expect.any(String) })
  })

  it('says how to start when there are no goals', async () => {
    stored = []
    await open()
    expect(root.textContent).toContain('No goals yet.')
    expect(buttonIn(root, 'Reorder')).toBeUndefined()
  })
})

describe('editing a goal', () => {
  it('happens on its card, in the one list', async () => {
    await open()
    expect(root.querySelectorAll('.goals-list')).toHaveLength(1)
    expect(labels()).toEqual(['Steps', 'Weight'])
    expect(root.querySelector('form')).toBeNull()
    expect(named('Edit Steps').getAttribute('aria-expanded')).toBe('false')

    await click(named('Edit Steps'))
    expect(named('Edit Steps').getAttribute('aria-expanded')).toBe('true')
    expect(cards()[0].contains(editor('Steps'))).toBe(true)
    expect(document.activeElement).toBe(field(editor('Steps'), 'Metric'))
  })

  it('saves the goal without touching the others', async () => {
    await open()
    await click(named('Edit Weight'))
    type(field(editor('Weight'), 'Max'), '80')
    const addedElsewhere: Goal = { ...steps, id: 'g4', min: 1 }
    stored = [...stored, addedElsewhere]
    await leave(field(editor('Weight'), 'Max'))
    expect(mocks.updateUserSettings).not.toHaveBeenCalled()

    await click(buttonIn(editor('Weight'), 'Save'))
    expect(stored).toEqual([steps, { ...weight, max: 80 }, addedElsewhere])
    expect(editor('Weight')).toBeNull()
    expect(status()).toBe('Goal saved')
    expect(document.activeElement).toBe(named('Edit Weight'))
  })

  it.each([
    ['Cancel', () => click(buttonIn(editor('Weight'), 'Cancel'))],
    ['Escape', async () => press(field(editor('Weight'), 'Max'), 'Escape')],
  ])('changes nothing on %s', async (_how, cancel) => {
    await open()
    await click(named('Edit Weight'))
    type(field(editor('Weight'), 'Max'), '80')
    await cancel()
    expect(editor('Weight')).toBeNull()
    expect(document.activeElement).toBe(named('Edit Weight'))
    expect(mocks.updateUserSettings).not.toHaveBeenCalled()

    await click(named('Edit Weight'))
    expect(field(editor('Weight'), 'Max').value).toBe('75')
  })

  it('does not save an invalid goal, and says why below the buttons', async () => {
    await open()
    await click(named('Edit Weight'))
    const max = field(editor('Weight'), 'Max')
    type(max, '')
    expect(buttonIn(editor('Weight'), 'Save').disabled).toBe(true)
    expect(alertIn(editor('Weight'))).toBeUndefined()
    press(max, 'Enter')
    expect(alertIn(editor('Weight'))).toBe('At least one of Min or Max is required')
    expect(mocks.updateUserSettings).not.toHaveBeenCalled()
  })

  it('keeps the draft when the save fails', async () => {
    mocks.updateUserSettings.mockRejectedValueOnce(new Error('The server said no'))
    await open()
    await click(named('Edit Weight'))
    type(field(editor('Weight'), 'Max'), '80')
    await click(buttonIn(editor('Weight'), 'Save'))
    expect(alertIn(editor('Weight'))).toBe('The server said no')
    expect(field(editor('Weight'), 'Max').value).toBe('80')

    await click(buttonIn(editor('Weight'), 'Save'))
    expect(stored).toEqual([steps, { ...weight, max: 80 }])
  })

  describe('while a save is under way', () => {
    const startSave = async () => {
      let answer!: (error?: Error) => void
      const saveNow = mocks.updateUserSettings.getMockImplementation()!
      mocks.updateUserSettings.mockImplementationOnce(async (body: { goals: Goal[] }) => {
        const error = await new Promise<Error | undefined>((resolve) => (answer = resolve))
        if (error) throw error
        return saveNow(body)
      })
      await open()
      await click(named('Edit Weight'))
      type(field(editor('Weight'), 'Max'), '80')
      press(field(editor('Weight'), 'Max'), 'Enter')
      act(() => editor('Weight').requestSubmit())
      await settle()
      return async (error?: Error) => {
        answer(error)
        await settle()
      }
    }
    const fields = () => editor('Weight').querySelector('fieldset')!

    it('takes no typing, and has the focus where it was when it fails', async () => {
      const finish = await startSave()
      expect(fields().disabled).toBe(true)
      // jsdom leaves the focus in a field that is disabled; a browser does not.
      act(() => field(editor('Weight'), 'Max').blur())

      await finish(new Error('The server said no'))
      expect(fields().disabled).toBe(false)
      expect(document.activeElement).toBe(field(editor('Weight'), 'Max'))
    })

    it('does not close an editor that was opened anew', async () => {
      const finish = await startSave()
      await click(buttonIn(editor('Weight'), 'Cancel'))
      await click(named('Edit Weight'))
      const max = field(editor('Weight'), 'Max')
      type(max, '90')

      await finish()
      expect(stored).toEqual([steps, { ...weight, max: 80 }])
      expect(status()).toBe('Goal saved')
      expect(field(editor('Weight'), 'Max')).toBe(max)
      expect(max.value).toBe('90')
      expect(document.activeElement).toBe(max)
    })
  })

  it('says so when the goal was deleted elsewhere, and keeps the draft', async () => {
    await open()
    await click(named('Edit Steps'))
    type(field(editor('Steps'), 'Min'), '80000')
    stored = [weight]
    await act(async () => void (await client.invalidateQueries({ queryKey: ['userSettings'] })))
    await settle()
    expect(labels()).toEqual(['Steps', 'Weight'])

    await click(buttonIn(editor('Steps'), 'Save'))
    expect(alertIn(editor('Steps'))).toBe('Not saved: this goal has been deleted in the meantime')
    expect(field(editor('Steps'), 'Min').value).toBe('80000')
    expect(mocks.updateUserSettings).not.toHaveBeenCalled()
    expect(status()).toBe('')

    await click(buttonIn(editor('Steps'), 'Cancel'))
    expect(labels()).toEqual(['Weight'])
  })

  it('is not disturbed by a refetch', async () => {
    await open()
    await click(named('Edit Weight'))
    type(field(editor('Weight'), 'Max'), '80')
    stored = [steps, { ...weight, max: 60, window: '7d' }]
    await act(async () => void (await client.invalidateQueries({ queryKey: ['userSettings'] })))
    await settle()
    expect(field(editor('Weight'), 'Max').value).toBe('80')
    expect(field(editor('Weight'), 'Window').value).toBe('1d')
  })

  it('works on several goals at a time', async () => {
    await open()
    await click(named('Edit Steps'))
    await click(named('Edit Weight'))
    type(field(editor('Steps'), 'Min'), '80000')
    type(field(editor('Weight'), 'Max'), '80')
    await click(buttonIn(editor('Weight'), 'Save'))
    expect(field(editor('Steps'), 'Min').value).toBe('80000')
    expect(stored).toEqual([steps, { ...weight, max: 80 }])
  })

  it('asks before it deletes, then moves on to the next goal', async () => {
    await open()
    await click(named('Edit Steps'))
    await click(buttonIn(editor('Steps'), 'Delete'))
    expect(stored).toEqual([steps, weight])
    expect(editor('Steps').textContent).toContain('Delete this goal?')

    await click(buttonIn(editor('Steps'), 'Delete'))
    expect(stored).toEqual([weight])
    expect(labels()).toEqual(['Weight'])
    expect(status()).toBe('Goal deleted')
    expect(document.activeElement).toBe(named('Edit Weight'))

    await click(named('Edit Weight'))
    await click(buttonIn(editor('Weight'), 'Delete'))
    await click(buttonIn(editor('Weight'), 'Delete'))
    expect(stored).toEqual([])
    expect(document.activeElement).toBe(opener())
  })

  it('edits a trend, which its card opens in the Chart Explorer', async () => {
    stored = [steps, sauna]
    await open()
    const href = cards()[1].querySelector<HTMLAnchorElement>('.goal-explore')!.getAttribute('href')
    expect(href).toBe(
      '/chart?source_type=activity_type&pattern=sauna&chart_type=trend&display_period=monthly&half_life_days=30',
    )
    expect(cards()[0].querySelector('.goal-explore')).toBeNull()

    await click(named('Edit Sauna'))
    const period = field(editor('Sauna'), 'Per')
    act(() => {
      period.value = 'weekly'
      period.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click(buttonIn(editor('Sauna'), 'Save'))
    expect(stored).toEqual([steps, { ...sauna, display_period: 'weekly' }])
  })
})

describe('a goal linked to', () => {
  afterEach(() => Reflect.deleteProperty(Element.prototype, 'scrollIntoView'))

  it('is brought into view once, and not when its history is opened on the page', async () => {
    const scrolledTo: string[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this.id)
    }
    mocks.fetchGoalsProgress.mockResolvedValue([{ ...weight, current: 74, losing_tomorrow: 0, unit: 'kg' }])
    mocks.fetchGoalHistory.mockResolvedValue({ days: [] })
    await open('/goals?history=g2')
    await act(() => client.invalidateQueries({ queryKey: ['goalsProgress'] }))
    expect(scrolledTo).toEqual(['goal-g2'])

    render(null, root)
    scrolledTo.length = 0
    await open()
    await click(root.querySelector<HTMLElement>('#goal-g2 a.goal-card')!)
    expect(root.querySelector('#goal-g2 a.goal-card')!.getAttribute('aria-expanded')).toBe('true')
    expect(scrolledTo).toEqual([])
  })
})

describe('leaving with an edit that is not saved', () => {
  const linkTo = async (href: string) => {
    const link = document.createElement('a')
    link.href = href
    document.body.append(link)
    const event = new MouseEvent('click', { bubbles: true, button: 0, cancelable: true, composed: true })
    link.addEventListener('click', (e) => e.preventDefault())
    act(() => void link.dispatchEvent(event))
    link.remove()
    await settle()
  }

  it('asks, but not on the page itself or without a change', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await open()
    await click(named('Edit Weight'))
    await linkTo('/feed')
    expect(confirm).not.toHaveBeenCalled()

    type(field(editor('Weight'), 'Max'), '80')
    await linkTo('/goals?history=g1&range=30d')
    expect(confirm).not.toHaveBeenCalled()
    await linkTo('/feed')
    expect(confirm).toHaveBeenCalledWith('Your changes to a goal are not saved. Leave anyway?')

    confirm.mockClear()
    await click(buttonIn(editor('Weight'), 'Save'))
    await linkTo('/feed')
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('Reorder', () => {
  const distance: Goal = { goal_type: 'metric', id: 'g5', metric: 'distance', min: 1000, window: '7d' }
  const ids = () => stored.map((goal) => goal.id)
  const live = () => root.querySelector('[aria-live="polite"]')!.textContent
  const start = async () => {
    stored = [steps, weight, distance]
    await open()
    await click(buttonIn(root, 'Reorder'))
  }
  const drag = (eventType: string, target: Element) =>
    act(() => void target.dispatchEvent(new Event(eventType, { bubbles: true, cancelable: true })))

  it('moves a goal with its buttons, and keeps the focus on it', async () => {
    await start()
    expect(root.querySelector('.goals-list a')).toBeNull()
    expect(root.querySelector('.goal-edit')).toBeNull()
    expect(named('Move Steps up').disabled).toBe(true)
    expect(named('Move Distance down').disabled).toBe(true)

    act(() => named('Move Steps down').focus())
    await click(named('Move Steps down'))
    expect(ids()).toEqual(['g2', 'g1', 'g5'])
    expect(labels()).toEqual(['Weight', 'Steps', 'Distance'])
    expect(live()).toBe('Steps moved to 2 of 3')
    expect(document.activeElement).toBe(named('Move Steps down'))

    await click(named('Move Steps down'))
    expect(ids()).toEqual(['g2', 'g5', 'g1'])
    expect(document.activeElement).toBe(named('Move Steps up'))

    await click(buttonIn(root, 'Done'))
    expect(named('Edit Steps')).not.toBeNull()
  })

  it('leaves the cards where they are when the order is saved, since moving them again loses the focus', async () => {
    await start()
    const orders: string[] = []
    const observer = new MutationObserver(() => orders.push(labels().join()))
    observer.observe(root.querySelector('.goals-list')!, { childList: true })
    // Without act, which would render only once all is saved.
    named('Move Steps down').click()
    await new Promise((resolve) => setTimeout(resolve, 50))
    observer.disconnect()
    expect(ids()).toEqual(['g2', 'g1', 'g5'])
    expect(orders).toEqual(['Weight,Steps,Distance'])
  })

  it('gives a dragged goal the place of the one it is dropped on', async () => {
    await start()
    const row = (index: number) => cards()[index].querySelector('.goal-card-row')!
    drag('dragstart', row(2))
    drag('dragover', row(0))
    expect(row(0).classList.contains('drag-over')).toBe(true)
    drag('drop', row(0))
    await settle()
    expect(ids()).toEqual(['g5', 'g1', 'g2'])
    expect(labels()).toEqual(['Distance', 'Steps', 'Weight'])
    expect(live()).toBe('Distance moved to 1 of 3')
  })

  it('puts the order back when it could not be saved', async () => {
    await start()
    mocks.updateUserSettings.mockRejectedValueOnce(new Error('The server said no'))
    await click(named('Move Steps down'))
    expect(labels()).toEqual(['Steps', 'Weight', 'Distance'])
    expect(alertIn(root)).toBe('The order was not saved: The server said no')

    await click(named('Move Steps down'))
    expect(alertIn(root)).toBeUndefined()
    expect(ids()).toEqual(['g2', 'g1', 'g5'])
  })

  it('saves the last order of quick moves, with no request in between, also after Done', async () => {
    await start()
    let answer = () => {}
    const settings = { goals: stored }
    mocks.fetchUserSettings.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(settings))),
    )
    act(() => {
      named('Move Steps down').click()
      named('Move Steps down').click()
      named('Move Weight down').click()
    })
    await click(buttonIn(root, 'Done'))
    expect(labels()).toEqual(['Distance', 'Weight', 'Steps'])
    await act(async () => answer())
    await settle()
    expect(mocks.updateUserSettings).toHaveBeenCalledTimes(2)
    expect(ids()).toEqual(['g5', 'g2', 'g1'])
    expect(labels()).toEqual(['Distance', 'Weight', 'Steps'])
  })

  it('keeps what was typed in an open editor', async () => {
    await open()
    await click(named('Edit Weight'))
    type(field(editor('Weight'), 'Max'), '80')
    await click(buttonIn(root, 'Reorder'))
    expect(editor('Weight').closest('[hidden]')).not.toBeNull()
    await click(named('Move Weight up'))
    await click(buttonIn(root, 'Done'))
    expect(editor('Weight').closest('[hidden]')).toBeNull()
    expect(field(editor('Weight'), 'Max').value).toBe('80')
    await click(buttonIn(editor('Weight'), 'Save'))
    expect(stored).toEqual([{ ...weight, max: 80 }, steps])
  })

  it('ends when a new goal is started', async () => {
    await start()
    await click(opener())
    expect(panel().hidden).toBe(false)
    expect(buttonIn(root, 'Done')).toBeUndefined()
  })
})
