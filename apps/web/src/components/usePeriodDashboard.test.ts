// @vitest-environment jsdom
import type { DashboardConfig, DashboardDataResponse } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../state/auth', () => ({ auth: { value: { user: 'maja' } } }))

import { configVersion, readPeriodData } from '../state/periodDataCache'
import { refetchBoardData, usePeriodDashboard } from './usePeriodDashboard'

const config: DashboardConfig = { period: { granularity: 'week' }, sections: [], version: 1 }
const answer = (period: string): DashboardDataResponse => ({ period, success: true, widget_data: {} })

const root = document.createElement('div')
const fetchData = vi.fn<(period?: string) => Promise<DashboardDataResponse>>()
const Board = () => h('p', null, usePeriodDashboard('one', config, fetchData)?.period)
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))))
const kept = () =>
  readPeriodData(
    () => sessionStorage,
    { boardId: 'one', granularity: 'week', period: null, version: configVersion(config), viewer: 'maja' },
    Date.now(),
  )?.data.period

beforeEach(() => sessionStorage.clear())
afterEach(() => {
  render(null, root)
  vi.clearAllMocks()
})

describe('usePeriodDashboard', () => {
  it('does not keep a late answer for the granularity of before a switch', async () => {
    let answerLate = (_: DashboardDataResponse) => {}
    fetchData.mockReturnValueOnce(new Promise((resolve) => (answerLate = resolve)))
    fetchData.mockResolvedValue(answer('2026-W50'))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    act(() => render(h(QueryClientProvider, { client }, h(Board, null)), root))
    await settle()

    await act(() => refetchBoardData(client, 'one'))
    await settle()
    expect(root.textContent).toBe('2026-W50')
    expect(kept()).toBe('2026-W50')

    answerLate(answer('2026-11'))
    await settle()
    expect(root.textContent).toBe('2026-W50')
    expect(kept()).toBe('2026-W50')
  })
})
