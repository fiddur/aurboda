// @vitest-environment jsdom
import type { DashboardConfig, DashboardWidget, RecentActivitiesData, WidgetDataMap } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchCustomMetrics: vi.fn(),
  fetchDashboard: vi.fn(),
  fetchDashboardData: vi.fn(),
  fetchRecentActivities: vi.fn(),
}))
vi.mock('../../state/api', async (importOriginal) => ({ ...(await importOriginal<object>()), ...mocks }))
vi.mock('../../state/auth', () => ({ auth: { value: { token: 'token', user: 'maja' } } }))
vi.mock('../../components/DueTodayCard', () => ({ DueTodayCard: () => null }))
vi.mock('../../components/GetStartedGuide', () => ({ GetStartedGuide: () => null }))
vi.mock('../../components/RunningActivities', () => ({ RunningActivities: () => null }))

import { PublicWidgetRenderer } from '../../components/widgets'
import { Dashboard } from './index'

const listing = (window: 'latest' | 'today'): DashboardWidget => ({
  config: { limit: 5, window },
  id: 'list',
  type: 'recent_activities',
})
const board = (widgets: DashboardWidget[], extra: Partial<DashboardConfig> = {}): DashboardConfig => ({
  sections: [{ id: 's', title: 'Section', type: 'charts', widgets }],
  version: 1,
  ...extra,
})
const activities = (names: string[]): RecentActivitiesData => ({
  activities: names.map((name) => ({
    activity_type: name,
    id: name,
    start_time: '2026-12-01T10:00:00Z',
    type_name: name,
  })),
  tz: 'Europe/Stockholm',
})

const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (config: DashboardConfig) => {
  mocks.fetchDashboard.mockResolvedValue(config)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Dashboard, null))), root))
  await settle()
}
const logLinks = () => [...root.querySelectorAll('a[href^="/add"]')]
const inCard = (link: Element) => link.closest('.recent-activities') !== null
const press = (element: HTMLElement) => act(() => element.click())

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} })
  document.body.append(root)
  mocks.fetchCustomMetrics.mockResolvedValue([])
  mocks.fetchDashboardData.mockResolvedValue({ widget_data: {} satisfies WidgetDataMap })
  mocks.fetchRecentActivities.mockResolvedValue(activities(['Running']))
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('logging an activity from Home', () => {
  it.each([[['Running']], [[]]])('is one tap in the card for today, which lists %j', async (names) => {
    mocks.fetchRecentActivities.mockResolvedValue(activities(names))
    await open(board([listing('today')]))
    expect(logLinks().map((a) => [a.textContent, a.getAttribute('aria-label'), inCard(a)])).toEqual([
      ['+ Log', 'Log an activity', true],
    ])
  })

  it.each([
    ['has no card for today', board([listing('latest')])],
    ['shows periods', board([listing('today')], { period: { granularity: 'week' } })],
  ])('is one tap in the header when Home %s', async (_name, config) => {
    await open(config)
    expect(logLinks().map((a) => [a.textContent, inCard(a)])).toEqual([['+ Log', false]])
  })

  it('is not offered while Home is edited', async () => {
    await open(board([listing('today')]))
    press(root.querySelector<HTMLElement>('.btn-edit')!)
    expect(root.querySelector('.widget-remove-btn')).not.toBeNull()
    expect(logLinks()).toEqual([])
  })

  it('is not offered to a visitor of a shared dashboard', () => {
    const client = new QueryClient()
    const card = h(PublicWidgetRenderer, {
      data: { data: activities(['Running']), type: 'recent_activities' },
      widget: listing('today'),
    })
    act(() => render(h(QueryClientProvider, { client }, card), root))
    expect(root.querySelector('.recent-activities')).not.toBeNull()
    expect(logLinks()).toEqual([])
  })
})
