// @vitest-environment jsdom
import type { DashboardConfig } from '@aurboda/api-spec'

import { dashboardPresetConfigs } from '@aurboda/api-spec'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PRESET_OPTIONS } from '../pages/Dashboards/presets'

const mocks = vi.hoisted(() => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  fetchDashboard: vi.fn(),
}))
vi.mock('../state/api', () => mocks)

import { DashboardStarterStrip } from './DashboardStarterStrip'

const home: DashboardConfig = {
  sections: [{ id: 'today', title: 'Today', type: 'metrics', widgets: [] }],
  version: 1,
}
const root = document.createElement('div')
const onBlank = vi.fn()
const onStart = vi.fn()
const buttons = () => [...root.querySelectorAll('button')]
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))))
const press = async (label: string) => {
  await act(async () =>
    buttons()
      .find((b) => b.textContent === label)!
      .click(),
  )
  await settle()
}

beforeEach(() => {
  document.body.append(root)
  const client = new QueryClient()
  act(() => render(h(QueryClientProvider, { client }, h(DashboardStarterStrip, { onBlank, onStart })), root))
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('DashboardStarterStrip', () => {
  it('offers the presets of the create form, by the same names', () => {
    expect(buttons().map((b) => b.textContent)).toEqual(PRESET_OPTIONS.map((o) => o.label))
  })

  it('starts from the home dashboard as it is now', async () => {
    mocks.fetchDashboard.mockResolvedValue(home)
    await press('Copy of home')
    expect(onStart).toHaveBeenCalledExactlyOnceWith(home)
  })

  it('starts from the month preset, its period included', async () => {
    await press('Month in data')
    expect(onStart).toHaveBeenCalledExactlyOnceWith(dashboardPresetConfigs.month_in_data.config)
    expect(onStart.mock.calls[0][0].period).toEqual({ granularity: 'month' })
  })

  it('leaves a blank dashboard as it is', async () => {
    await press('Blank')
    expect(onBlank).toHaveBeenCalledOnce()
    expect(onStart).not.toHaveBeenCalled()
  })

  it('says when the home dashboard could not be read', async () => {
    mocks.fetchDashboard.mockRejectedValue(new Error('offline'))
    await press('Copy of home')
    expect(root.querySelector('[role=alert]')?.textContent).toBe('Could not load it. Please try again.')
    expect(onStart).not.toHaveBeenCalled()
  })

  it('drops an answer that comes after the strip is gone', async () => {
    let answer = (_: DashboardConfig) => {}
    mocks.fetchDashboard.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await press('Copy of home')
    act(() => render(null, root))
    answer(home)
    await settle()
    expect(onStart).not.toHaveBeenCalled()
  })
})
