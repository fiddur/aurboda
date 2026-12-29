// @vitest-environment jsdom
import type { SharedDashboard } from '@aurboda/api-spec'

import { dashboardPresetConfigs } from '@aurboda/api-spec'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token', user: 'maja' } },
  createSharedDashboard: vi.fn(),
  listSharedDashboards: vi.fn(),
  listSharedExercises: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => mocks)

import { Dashboards } from './index'

const created = (config: SharedDashboard['config']): SharedDashboard => ({
  config,
  created_at: '2026-12-01T08:00:00.000Z',
  id: 'new',
  name: 'New dashboard',
  period_fixed: null,
  period_from: null,
  period_lock: 'latest',
  share_url: 'https://aurboda.test/u/maja/abc',
  slug: 'abc',
  updated_at: '2026-12-01T08:00:00.000Z',
  visibility: 'private',
})

const root = document.createElement('div')
let client: QueryClient
const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const create = async () => {
  await act(async () => [...root.querySelectorAll('button')].find((b) => b.textContent === 'Create')!.click())
  await settle()
}

beforeEach(async () => {
  document.body.append(root)
  mocks.listSharedDashboards.mockResolvedValue([])
  mocks.listSharedExercises.mockResolvedValue([])
  history.replaceState(null, '', '/dashboards')
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Dashboards, null))), root))
  await settle()
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('creating a dashboard', () => {
  it('opens an empty one ready to edit', async () => {
    mocks.createSharedDashboard.mockResolvedValue(created(dashboardPresetConfigs.blank.config))
    await create()
    expect(location.pathname + location.search).toBe('/u/maja/abc?edit=1')
  })

  it('opens one that has cards to look at', async () => {
    mocks.createSharedDashboard.mockResolvedValue(created(dashboardPresetConfigs.month_in_data.config))
    await create()
    expect(location.pathname + location.search).toBe('/u/maja/abc')
  })

  it('has the new one in the list before the list is read again', async () => {
    const board = created(dashboardPresetConfigs.blank.config)
    mocks.createSharedDashboard.mockResolvedValue(board)
    mocks.listSharedDashboards.mockReturnValue(new Promise(() => {}))
    await create()
    expect(client.getQueryData(['sharedDashboards'])).toEqual([board])
  })
})
