// @vitest-environment jsdom
import type { DashboardWidget, MetricCardData, SparklineCardData, WidgetData } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../state/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchBaseline: vi.fn().mockResolvedValue(null),
  fetchCustomMetrics: vi.fn().mockResolvedValue([]),
  fetchPeriodSummary: vi.fn().mockResolvedValue({ metrics: [] }),
  fetchSteps: vi.fn().mockResolvedValue([]),
}))
vi.mock('../../state/auth', () => ({ auth: { value: { token: 'token' } } }))

import { MetricCardView, PublicWidgetRenderer, SparklineCardView, WidgetRenderer } from './index'

const metricData: MetricCardData = { count: 30, max: 60, trend_percent: 12, value: 50 }
const sparklineData: SparklineCardData = {
  count: 30,
  series: [
    { time: '2026-05-01T00:00:00.000Z', value: 8000 },
    { time: '2026-05-02T00:00:00.000Z', value: 9000 },
  ],
  trend_percent: 12,
  value: 8500,
}
const metricCard: DashboardWidget = {
  config: { metric: 'hrv_7day', title: 'HRV' },
  id: 'm',
  type: 'metric_card',
}
const sparklineCard: DashboardWidget = { config: { metric: 'steps' }, id: 's', type: 'sparkline_card' }
const cards: { data: WidgetData; href: string; widget: DashboardWidget }[] = [
  { data: { data: metricData, type: 'metric_card' }, href: '/metric/hrv_rmssd', widget: metricCard },
  { data: { data: sparklineData, type: 'sparkline_card' }, href: '/metric/steps', widget: sparklineCard },
]

const root = document.createElement('div')
const show = async (content: ComponentChildren) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => render(h(QueryClientProvider, { client }, content), root))
}
const card = () => root.querySelector('.metric-card')

beforeEach(() => void document.body.append(root))
afterEach(() => {
  render(null, root)
  root.remove()
})

describe.each([
  [
    'MetricCardView',
    (href?: string) => h(MetricCardView, { config: metricCard.config, data: metricData, href }),
  ],
  [
    'SparklineCardView',
    (href?: string) => h(SparklineCardView, { config: sparklineCard.config, data: sparklineData, href }),
  ],
])('%s', (_name, view) => {
  it('is one link when it is given an address, with nothing to press inside', async () => {
    await show(view('/metric/steps'))
    expect(card()?.tagName).toBe('A')
    expect(card()?.getAttribute('href')).toBe('/metric/steps')
    expect(card()?.querySelector('a, button, input, select, [tabindex]')).toBeNull()
  })

  it('is a plain card without one', async () => {
    await show(view())
    expect(card()?.tagName).toBe('DIV')
    expect(root.querySelector('a')).toBeNull()
  })
})

describe.each(cards)('the $widget.type of a board', ({ data, href, widget }) => {
  it("opens the metric's page on the owner's live board, but not while it is arranged", async () => {
    await show(h(WidgetRenderer, { widget }))
    expect(card()?.getAttribute('href')).toBe(href)

    await show(h(WidgetRenderer, { isEditing: true, widget }))
    expect(card()?.tagName).toBe('DIV')
    expect(root.querySelector('a, button')).toBeNull()
  })

  it("opens it on the owner's period board, but not for a visitor or while it is arranged", async () => {
    await show(h(PublicWidgetRenderer, { data, owner: true, widget }))
    expect(card()?.getAttribute('href')).toBe(href)

    await show(h(PublicWidgetRenderer, { data, widget }))
    expect(card()?.tagName).toBe('DIV')

    await show(h(PublicWidgetRenderer, { data, isEditing: true, owner: true, widget }))
    expect(card()?.tagName).toBe('DIV')
  })
})
