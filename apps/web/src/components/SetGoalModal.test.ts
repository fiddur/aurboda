// @vitest-environment jsdom
import type { Goal } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchUserSettings: vi.fn(),
  previewGoal: vi.fn(),
  requestErrorMessage: vi.fn((_error: unknown, fallback: string) => fallback),
  updateUserSettings: vi.fn(),
}))
vi.mock('../state/api', () => mocks)
vi.mock('../state/auth', () => ({ auth: { value: { token: 'token' } } }))

import { SetGoalModal } from './SetGoalModal'

const steps: Goal = { goal_type: 'metric', id: 'new', metric: 'steps', window: '1d' }
const coffee: Goal = {
  aggregation: 'count',
  display_period: 'monthly',
  goal_type: 'trend',
  half_life_days: 15,
  id: 'new',
  pattern: 'coffee',
  source_type: 'activity_type',
}
const other: Goal = { goal_type: 'metric', id: 'other', metric: 'distance', min: 1, window: '7d' }

const root = document.createElement('div')
const onClose = vi.fn()
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
const open = async (goal: Goal) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() =>
    render(h(QueryClientProvider, { client }, h(SetGoalModal, { goal, key: goal.goal_type, onClose })), root),
  )
  await settle()
}
const button = (label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!
const field = (label: string) => {
  const id = [...root.querySelectorAll('label')].find((l) => l.textContent === label)?.htmlFor
  return id ? root.querySelector<HTMLInputElement>(`[id="${id}"]`) : null
}
const type = (label: string, value: string) =>
  act(() => {
    field(label)!.value = value
    field(label)!.dispatchEvent(new Event('input', { bubbles: true }))
  })
const press = async (label: string) => {
  act(() => button(label).click())
  await settle()
}

beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close() {
    this.open = false
    setTimeout(() => this.dispatchEvent(new Event('close')))
  }
  document.body.append(root)
  mocks.fetchUserSettings.mockResolvedValue({ goals: [other] })
  mocks.updateUserSettings.mockImplementation(async (body: object) => body)
  mocks.previewGoal.mockResolvedValue({ current: 6120, title: 'Steps', unit: 'count' })
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  vi.clearAllMocks()
})

describe('SetGoalModal', () => {
  it('says what the goal follows and its value now, and starts in Min', async () => {
    await open(steps)
    expect(root.querySelector('dialog')!.open).toBe(true)
    expect(root.textContent).toContain('Set a goal')
    expect(root.querySelector('.set-goal-label')!.textContent).toBe('Steps')
    expect(root.textContent).toContain('Total over the window')
    expect(root.querySelector('.goal-current')!.textContent).toBe(`Current: ${(6120).toLocaleString()}`)
    expect(field('Window')!.value).toBe('1d')
    expect(document.activeElement).toBe(field('Min'))
  })

  it('has no window for a trend', async () => {
    mocks.previewGoal.mockResolvedValue({ current: 12.5, title: 'My coffee', unit: 'per month' })
    await open(coffee)
    expect(root.textContent).toContain('Count per month, 15-day half-life')
    expect(root.querySelector('.set-goal-label')!.textContent).toBe('My coffee')
    expect(field('Min')).not.toBeNull()
    expect(field('Window')).toBeNull()
  })

  it('creates the goal after those saved, and links to it', async () => {
    await open(steps)
    expect(button('Create goal').disabled).toBe(true)
    type('Min', '8000')
    type('Window', '7d')
    await press('Create goal')
    expect(mocks.updateUserSettings).toHaveBeenCalledExactlyOnceWith(
      { goals: [other, { ...steps, min: 8000, window: '7d' }] },
      { replaces_knowingly: true },
    )
    expect(root.querySelector('[role=status]')!.textContent).toBe('Goal created')
    expect(root.querySelector('a')!.getAttribute('href')).toMatch(/^\/goals\?history=new/)
    expect(document.activeElement).toBe(button('Done'))
    expect(onClose).not.toHaveBeenCalled()
    await press('Done')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the name while the value for another window is awaited', async () => {
    mocks.previewGoal.mockResolvedValue({ current: 100, title: 'Gym · Best e1RM', unit: 'kg' })
    await open({
      activity_type: 'strength_training',
      aggregation: 'max',
      goal_type: 'measure',
      id: 'new',
      measure: 'e1rm',
      window: '30d',
    })
    type('Window', '60d')
    expect(root.querySelector('.goal-current')!.textContent).toBe('Current: …')
    expect(root.querySelector('.set-goal-label')!.textContent).toBe('Gym · Best e1RM')
  })

  it('names the goal by itself when its value cannot be had', async () => {
    mocks.previewGoal.mockRejectedValue(new Error('offline'))
    await open(coffee)
    expect(root.querySelector('.set-goal-label')!.textContent).toBe('Coffee')
  })

  it('keeps what was typed when the save fails', async () => {
    mocks.updateUserSettings.mockRejectedValueOnce(new Error('offline'))
    await open(steps)
    type('Min', '8000')
    await press('Create goal')
    expect(root.querySelector('[role=alert]')!.textContent).toBe('Failed to create the goal')
    expect(field('Min')!.value).toBe('8000')
    await press('Create goal')
    expect(root.textContent).toContain('Goal created')
  })

  it('closes from Cancel without saving', async () => {
    await open(steps)
    await press('Cancel')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mocks.updateUserSettings).not.toHaveBeenCalled()
  })

  it('closes from a press beside the box, not from one that started inside it', async () => {
    await open(steps)
    const dialog = root.querySelector('dialog')!
    const pressOn = (element: Element) =>
      act(() => void element.dispatchEvent(new Event('mousedown', { bubbles: true })))
    pressOn(field('Min')!)
    act(() => dialog.click())
    await settle()
    expect(onClose).not.toHaveBeenCalled()
    pressOn(dialog)
    act(() => dialog.click())
    await settle()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
