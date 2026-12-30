// @vitest-environment jsdom
import type { ActivityTimerConfig } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addActivity: vi.fn(),
  addActivityTypeDefinition: vi.fn(),
  apiErrorMessage: (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback),
  fetchActivityTypeCatalog: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchDashboard: vi.fn(),
  fetchDue: vi.fn(),
  fetchRunningActivities: vi.fn(),
  softDeleteActivity: vi.fn(),
  startActivity: vi.fn(),
  stopActivity: vi.fn(),
}))
const menu = vi.hoisted(() => ({ hidden: [] as string[] }))
const player = vi.hoisted(() => ({
  timerAudio: { unlock: vi.fn() },
  timerRunner: { release: vi.fn(), run: { value: null } },
}))
vi.mock('../state/api', () => mocks)
vi.mock('../state/auth', () => ({ auth: { value: { token: 'token', user: 'maja' } } }))
vi.mock('./TimerPlayer/runner', () => player)
vi.mock('./useMenuSettings', () => ({ useMenuSettings: () => menu }))

import { setLeaveGuard } from '../leaveGuard'
import { QuickCapture } from './QuickCapture'

const running = (id: string, activity_type: string, minutesAgo: number) => ({
  activity_type,
  data: { in_progress: true },
  id,
  start_time: new Date(Date.now() - minutesAgo * 60_000),
})

const cards = (...configs: ActivityTimerConfig[]) =>
  mocks.fetchDashboard.mockResolvedValue({
    sections: [
      {
        id: 's',
        title: 'Timers',
        type: 'metrics',
        widgets: configs.map((config, i) => ({ config, id: `t${i}`, type: 'activity_timer' })),
      },
    ],
    version: 1,
  })

const due = (...forms: string[]) =>
  mocks.fetchDue.mockResolvedValue({
    slots: forms.map((form_id) => ({ form_id, scheduled_for: 's1', state: 'due', time: '08:00' })),
  })

let root: HTMLElement
let go: (url: string) => void
const onClose = vi.fn()
const App = () => {
  go = useLocation().route
  return h(QuickCapture, { onClose })
}

/** An act renders once, at its end: the dashboard's answer mounts the chips, whose own answers need another. */
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
}
const open = async (url = '/people') => {
  window.history.pushState(null, '', url)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(() =>
    render(h(QueryClientProvider, { children: h(LocationProvider, {}, h(App, {})), client }), root),
  )
  await settle()
}
const chips = () => [...root.querySelectorAll<HTMLButtonElement>('.quick-capture-chip')]
const tapChip = async (name: string) => {
  await act(() =>
    chips()
      .find((chip) => chip.getAttribute('aria-label') === name)
      ?.click(),
  )
  await settle()
}
const link = (text: string) => [...root.querySelectorAll('a')].find((a) => a.textContent === text)

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close() {
    this.open = false
    this.dispatchEvent(new Event('close'))
  }
  window.scrollTo = vi.fn()
  root = document.createElement('div')
  document.body.append(root)
  menu.hidden = []
  cards()
  due()
  mocks.fetchRunningActivities.mockResolvedValue([])
  mocks.fetchActivityTypeCatalog.mockResolvedValue({ entries: [] })
  mocks.fetchActivityTypeDefinitions.mockResolvedValue(
    ['reading', 'yoga', 'coffee'].map((name) => ({ display_name: name.toUpperCase(), name })),
  )
  mocks.startActivity.mockResolvedValue({})
  mocks.addActivity.mockResolvedValue({ data: { id: 'c1' } })
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  vi.clearAllMocks()
})

describe('what the sheet shows', () => {
  it('is the four tiles and All options when nothing runs, is due or has a card', async () => {
    await open()
    expect(root.querySelector('dialog')?.getAttribute('aria-label')).toBe('Quick capture')
    expect([...root.querySelectorAll('.quick-capture a')].map((a) => a.getAttribute('href'))).toEqual([
      '/meals',
      '/strength/workouts',
      '/journal/new',
      '/check-ins',
      '/add',
    ])
    expect(root.querySelector('.quick-capture section')).toBeNull()
  })

  it('is what runs, the timers that do not, the check-ins due and the rest, in that order', async () => {
    cards({ activity_types: ['reading', 'yoga'] }, { activity_types: ['coffee'], single_tap: true })
    due('morning', 'evening')
    mocks.fetchRunningActivities.mockResolvedValue([running('r', 'reading', 40)])
    await open()
    expect([...(root.querySelector('.quick-capture')?.children ?? [])].map((el) => el.className)).toEqual([
      'running-activities',
      '',
      'quick-capture-messages',
      'quick-capture-due',
      'quick-capture-tiles',
      'quick-capture-all',
    ])
    expect(chips().map((chip) => chip.getAttribute('aria-label'))).toEqual([
      'Start a YOGA timer',
      'Log COFFEE',
    ])
    expect(link('2 check-ins due')?.getAttribute('href')).toBe('/check-ins')
  })

  it('has at most eight timers', async () => {
    const types = Array.from({ length: 12 }, (_, i) => `type_${i}`)
    cards(...[0, 4, 8].map((i) => ({ activity_types: types.slice(i, i + 4) })))
    await open()
    expect(chips()).toHaveLength(8)
  })

  it('leaves out the pages hidden from the menu, without asking for their check-ins', async () => {
    menu.hidden = ['/check-ins', '/strength', '/add']
    due('morning')
    await open()
    expect([...root.querySelectorAll('.quick-capture a')].map((a) => a.textContent)).toEqual([
      '🍽️Meal',
      '📔Journal',
    ])
    expect(mocks.fetchDue).not.toHaveBeenCalled()
  })
})

describe('a timer chip', () => {
  it('waits until it is known what runs', async () => {
    cards({ activity_types: ['yoga'] })
    mocks.fetchRunningActivities.mockReturnValue(new Promise(() => {}))
    await open()
    expect(chips().map((chip) => chip.disabled)).toEqual([true])
  })

  it("starts its type, stops the card's other timer, and stays open with both shown", async () => {
    cards({ activity_types: ['reading', 'yoga'] })
    mocks.fetchRunningActivities.mockResolvedValue([running('r', 'reading', 35)])
    await open()
    mocks.fetchRunningActivities.mockResolvedValue([running('y', 'yoga', 0)])
    await tapChip('Start a YOGA timer')
    expect(player.timerAudio.unlock).toHaveBeenCalledTimes(1)
    expect(mocks.stopActivity).toHaveBeenCalledExactlyOnceWith('r')
    expect(mocks.startActivity).toHaveBeenCalledExactlyOnceWith({ activity_type: 'yoga' })
    expect(root.querySelector('.running-activities')?.textContent).toContain('YOGA')
    expect(chips().map((chip) => chip.getAttribute('aria-label'))).toEqual(['Start a READING timer'])
    expect(root.querySelector('.quick-capture-message')?.textContent).toBe(
      'READING · Saved · 35 min · Add details',
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('logs a moment for a card with one tap, with a link to it', async () => {
    cards({ activity_types: ['coffee'], single_tap: true })
    await open()
    await tapChip('Log COFFEE')
    expect(mocks.startActivity).not.toHaveBeenCalled()
    expect(mocks.addActivity).toHaveBeenCalledTimes(1)
    expect(root.querySelector('.quick-capture-message')?.textContent).toMatch(/^COFFEE · Logged \d\d:\d\d/)
    expect(link('Add details')?.getAttribute('href')).toBe('/detail/activity/c1')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('opens what it logged when the card says so', async () => {
    cards({ activity_types: ['coffee'], open_after_stop: true, single_tap: true })
    await open()
    await tapChip('Log COFFEE')
    expect(window.location.pathname).toBe('/detail/activity/c1')
    expect(onClose).toHaveBeenCalled()
  })

  it('stays on a page with something unsaved, unless that may go', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    setLeaveGuard({ allow: () => false, message: 'Leave without saving?', unsaved: () => true })
    cards({ activity_types: ['coffee'], open_after_stop: true, single_tap: true })
    await open()
    await tapChip('Log COFFEE')
    setLeaveGuard(undefined)
    expect(confirm).toHaveBeenCalledWith('Leave without saving?')
    expect(window.location.pathname).toBe('/people')
    expect(link('Add details')?.getAttribute('href')).toBe('/detail/activity/c1')
  })

  it('says why it did not start', async () => {
    cards({ activity_types: ['yoga'] })
    mocks.startActivity.mockRejectedValue(new Error('No network'))
    await open()
    await tapChip('Start a YOGA timer')
    expect(root.querySelector('.quick-capture-error')?.textContent).toBe('No network')
    expect(chips()[0].disabled).toBe(false)
  })
})

describe('the sheet closes', () => {
  it('when the page changes', async () => {
    await open()
    expect(onClose).not.toHaveBeenCalled()
    await act(() => go('/meals'))
    expect(onClose).toHaveBeenCalled()
  })

  it('from a link to the page it lies over, but not from one opened in a new tab', async () => {
    await open('/add')
    const click = (init: MouseEventInit = {}) =>
      act(() => {
        link('All options')?.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, ...init }),
        )
      })
    const stay = (e: Event) => e.preventDefault()
    window.addEventListener('click', stay)
    await click({ ctrlKey: true })
    expect(onClose).not.toHaveBeenCalled()
    await click()
    window.removeEventListener('click', stay)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('from its close button', async () => {
    await open()
    await act(() => root.querySelector<HTMLButtonElement>('button[aria-label=Close]')?.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
