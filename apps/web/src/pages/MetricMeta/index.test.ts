// @vitest-environment jsdom
import type { CustomMetricDefinition, MetricCatalogResult, MetricList } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider, Route, Router } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  auth: { value: { token: 'token' } },
  fetchCustomMetrics: vi.fn(),
  fetchMeasurements: vi.fn(),
  fetchMetricCatalog: vi.fn(),
  fetchMetricList: vi.fn(),
  fetchMetricTimeSeriesWithSource: vi.fn(),
  fetchTrend: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => mocks)

import { MetricMeta } from './index'

const grip: CustomMetricDefinition = {
  aggregation: 'avg',
  description: 'Grip strength',
  name: 'grip/left',
  unit: 'kg',
}
const catalog: MetricCatalogResult = { entries: [], groups: [], version: '1' }
const list: MetricList = { groups: [], metrics: [] }

const root = document.createElement('div')
const scrollIntoView = vi.fn()
const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (address: string) => {
  history.replaceState(null, '', address)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() =>
    render(
      h(
        QueryClientProvider,
        { client },
        h(
          LocationProvider,
          null,
          h(Router, null, h(Route, { component: MetricMeta, path: '/metric/:metricName' })),
        ),
      ),
      root,
    ),
  )
  await settle()
}
const headings = () => [...root.querySelectorAll('h2')].map((heading) => heading.textContent)
const chartLinks = () =>
  [...root.querySelectorAll<HTMLAnchorElement>('.metric-meta-section:first-of-type a')].map((a) =>
    a.getAttribute('href'),
  )

beforeEach(() => {
  document.body.append(root)
  Element.prototype.scrollIntoView = scrollIntoView
  mocks.fetchCustomMetrics.mockResolvedValue([grip])
  mocks.fetchMeasurements.mockResolvedValue({
    measurements: [],
    metric: 'grip/left',
    next_cursor: null,
    sources: [],
    unit: 'kg',
  })
  mocks.fetchMetricCatalog.mockResolvedValue(catalog)
  mocks.fetchMetricList.mockResolvedValue(list)
  mocks.fetchMetricTimeSeriesWithSource.mockResolvedValue([])
  mocks.fetchTrend.mockResolvedValue({
    current_value: 42,
    display_unit: 'kg',
    history: [
      { date: '2026-05-01', value: 41 },
      { date: '2026-05-02', value: 42 },
    ],
  })
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('MetricMeta', () => {
  it('has the trend first, then the definition and the measurements', async () => {
    await open('/metric/grip%2Fleft')
    expect(headings()).toEqual(['Trend', 'Definition', 'Merge', 'Measurements', 'Related'])
  })

  it('leads from the button and the chart to the same view of the metric', async () => {
    await open('/metric/grip%2Fleft')
    const href =
      '/chart?source_type=metric&pattern=grip%2Fleft&lookback_days=90&chart_type=bar&aggregation=mean'
    expect(chartLinks()).toEqual([href, href])

    const select = root.querySelector('select')!
    select.value = '30'
    await act(async () => void select.dispatchEvent(new Event('change', { bubbles: true })))
    await settle()
    expect(chartLinks()).toEqual([
      href.replace('lookback_days=90', 'lookback_days=30'),
      href.replace('lookback_days=90', 'lookback_days=30'),
    ])
  })

  it('shows the trend of a metric that is worked out when it is read', async () => {
    mocks.fetchTrend.mockResolvedValue({
      current_value: 1260,
      display_unit: 'sec per day',
      history: [
        { date: '2026-05-01', value: 1200 },
        { date: '2026-05-02', value: 1260 },
      ],
    })
    await open('/metric/hr_zone_2_sec')
    expect(root.querySelector('.metric-meta-trend-number')?.textContent).toBe('1260.00')
    expect(root.textContent).not.toContain('No measurements in this period')
  })

  it('goes to the measurements of a defined metric without waiting for the metric list', async () => {
    mocks.fetchMetricList.mockReturnValue(new Promise(() => {}))
    await open('/metric/grip%2Fleft?date=2026-05-02')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('waits for the list with a metric that has no definition, whose section comes from it', async () => {
    let answer: (value: MetricList) => void = () => {}
    mocks.fetchMetricList.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await open('/metric/grip_right?date=2026-05-02')
    expect(scrollIntoView).not.toHaveBeenCalled()

    answer(list)
    await settle()
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })
})
