// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addActivity: vi.fn(),
  addEntityComment: vi.fn(),
  fetchActivityTypeCatalog: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchRecentActivities: vi.fn(),
  startActivity: vi.fn(),
  startTimer: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => ({ auth: { value: { token: 'token', user: 'maja' } } }))
vi.mock('../../components/RunningActivities', () => ({ RunningActivities: () => null }))
vi.mock('../../components/RunningActivities/queries', () => ({ invalidateRunningViews: vi.fn() }))
vi.mock('../../components/TimerPlayer/runner', () => ({ timerRunner: { start: mocks.startTimer } }))
vi.mock('../../components/TimerPlayer/TimerPlayer', () => ({ ActiveTimerPlayer: () => null }))
vi.mock('../../components/WithPicker', () => ({ WithPicker: () => null }))

import { accountStorageFor } from '../../state/account-storage'
import { readWhenModes, rememberWhenMode } from '../../state/whenMemory'
import { AddData } from './index'

const gong = { id: 't1', name: 'Gong' }
const type = (name: string, display_name: string, fields = {}) => ({
  display_category: 'other',
  display_name,
  name,
  ...fields,
})
const stored = new Map<string, string>()
const mine = () => accountStorageFor(localStorage, 'maja')
const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (address = '/add') => {
  history.replaceState(null, '', address)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(AddData, null))), root))
  await settle()
}
const click = async (element: HTMLElement) => {
  act(() => element.click())
  await settle()
}
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)!
const pick = (label: string) => click(button(label))
const radio = (mode: string) =>
  root.querySelector<HTMLInputElement>(`input[name="add-when"][value="${mode}"]`)!
const chosen = () => root.querySelector<HTMLInputElement>('input[name="add-when"]:checked')!.value
const submit = () => click(root.querySelector<HTMLButtonElement>('.add-submit')!)

beforeEach(() => {
  stored.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  })
  document.body.append(root)
  mocks.fetchActivityTypeCatalog.mockResolvedValue({ entries: [] })
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([
    type('coffee', 'Coffee'),
    type('run', 'Run'),
    type('meditation', 'Meditation', { timers: [gong] }),
  ])
  mocks.fetchRecentActivities.mockResolvedValue({
    activities: ['coffee', 'run', 'meditation'].map((activity_type) => ({ activity_type })),
  })
  mocks.addActivity.mockResolvedValue({ data: { id: 'a1' } })
  mocks.startActivity.mockResolvedValue({ data: { id: 'a1' } })
  mocks.startTimer.mockReturnValue(true)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('the When choice on the Add page', () => {
  it('is the one last used for the type that is picked, else Starting now', async () => {
    rememberWhenMode('coffee', 'moment', mine())
    await open()
    expect(chosen()).toBe('now')
    await pick('Coffee')
    expect(chosen()).toBe('moment')
    await pick('Run')
    expect(chosen()).toBe('now')
  })

  it('stays as chosen by hand when a type is picked, until the activity is saved', async () => {
    rememberWhenMode('coffee', 'moment', mine())
    await open()
    await click(radio('earlier'))
    await pick('Coffee')
    expect(chosen()).toBe('earlier')

    await submit()
    expect(root.textContent).toContain('Activity added.')
    expect([...readWhenModes(mine())]).toEqual([['coffee', 'earlier']])
    expect(chosen()).toBe('earlier')

    await pick('Run')
    expect(chosen()).toBe('now')
  })

  it('stays Earlier when the page was opened with a time', async () => {
    rememberWhenMode('coffee', 'moment', mine())
    await open('/add?time=2026-12-01T10:00:00Z')
    await pick('Coffee')
    expect(chosen()).toBe('earlier')
  })

  it('brings the time of now when a type is picked or the page is shown again, and keeps one that was set', async () => {
    rememberWhenMode('coffee', 'moment', mine())
    vi.useFakeTimers({ now: new Date(2026, 11, 1, 8, 0), toFake: ['Date'] })
    const time = () => root.querySelector<HTMLInputElement>('input[type="datetime-local"]')!
    await open()
    vi.setSystemTime(new Date(2026, 11, 1, 11, 0))
    await pick('Coffee')
    expect(time().value).toBe('2026-12-01T11:00')

    const comeBack = () => act(() => void document.dispatchEvent(new Event('visibilitychange')))
    vi.setSystemTime(new Date(2026, 11, 1, 13, 0))
    comeBack()
    expect(time().value).toBe('2026-12-01T13:00')

    time().value = '2026-12-01T09:30'
    act(() => void time().dispatchEvent(new Event('input', { bubbles: true })))
    await click(radio('moment'))
    await pick('Coffee')
    comeBack()
    expect(time().value).toBe('2026-12-01T09:30')
  })

  it('is not remembered from a form that was left or not accepted', async () => {
    mocks.addActivity.mockRejectedValue(new Error('No such type'))
    await open()
    await pick('Coffee')
    await click(radio('moment'))
    expect(readWhenModes(mine()).size).toBe(0)
    await submit()
    expect(root.textContent).toContain('No such type')
    expect(readWhenModes(mine()).size).toBe(0)
    await pick('Run')
    expect(chosen()).toBe('moment')
  })

  it('is remembered from a timer, and picking a type goes back to No timer', async () => {
    await open()
    await click(radio('moment'))
    await pick('Meditation')
    await submit()
    expect(readWhenModes(mine()).get('meditation')).toBe('moment')

    const timerChip = () => root.querySelector<HTMLElement>('[role="group"] button:last-child')!
    await click(radio('now'))
    await click(timerChip())
    expect(timerChip().getAttribute('aria-pressed')).toBe('true')
    await submit()
    expect(mocks.startTimer).toHaveBeenCalledOnce()
    expect(readWhenModes(mine()).get('meditation')).toBe('now')

    await pick('Meditation')
    expect(chosen()).toBe('now')
    expect(button('No timer').getAttribute('aria-pressed')).toBe('true')
  })

  it('is not remembered from a timer that could not start', async () => {
    mocks.startTimer.mockReturnValue(false)
    await open()
    await pick('Meditation')
    await click(root.querySelector<HTMLElement>('[role="group"] button:last-child')!)
    await submit()
    expect(root.textContent).toContain('A timer is already playing')
    expect(readWhenModes(mine()).size).toBe(0)
  })
})
