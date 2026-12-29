// @vitest-environment jsdom
import type { MetricCatalogResult, MetricList } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addCustomMetric: vi.fn(),
  apiErrorMessage: (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback),
  auth: { value: { token: 'token' } },
  fetchCustomMetrics: vi.fn(),
  fetchMetricCatalog: vi.fn(),
  fetchMetricList: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => mocks)

import { MetricTypes } from './index'

const list: MetricList = {
  groups: [
    { key: 'body_composition', name: 'Body composition' },
    { key: 'heart', name: 'Heart' },
    { key: 'no_definition', name: 'Without a definition' },
  ],
  metrics: [
    {
      calculated: false,
      display_name: 'Weight',
      group: 'body_composition',
      latest: {
        id: '2026-05-03T07:00:00.000Z|weight|withings',
        source: 'withings',
        time: '2026-05-03T07:00:00.000Z',
        value: 72.4,
      },
      name: 'weight',
      origin: 'built_in',
      unit: 'kg',
    },
    {
      calculated: false,
      display_name: 'HRV (RMSSD)',
      group: 'heart',
      name: 'hrv_rmssd',
      origin: 'built_in',
      unit: 'ms',
    },
    {
      calculated: false,
      display_name: 'Grip',
      group: 'no_definition',
      latest: {
        id: '2026-05-03T07:00:00.000Z|grip|aurboda',
        source: 'aurboda',
        time: '2026-05-03T07:00:00.000Z',
        value: 40,
      },
      name: 'grip',
      origin: 'no_definition',
      unit: 'kg',
    },
  ],
}
const catalog: MetricCatalogResult = {
  entries: [
    {
      aliases: ['LDL'],
      display_name: 'LDL cholesterol',
      group: 'lipids',
      in_use: false,
      name: 'ldl_cholesterol',
      unit: 'mmol/L',
      units: [],
    },
  ],
  groups: [{ key: 'lipids', name: 'Lipids' }],
  version: '1',
}

const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (address: string) => {
  history.replaceState(null, '', address)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(MetricTypes, null))), root))
  await settle()
}
const links = () => [...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)!
const type = async (input: HTMLInputElement, value: string) => {
  input.value = value
  await act(async () => void input.dispatchEvent(new Event('input', { bubbles: true })))
}
const inputOf = (label: string) =>
  [...root.querySelectorAll('label')]
    .find((element) => element.textContent?.includes(label))!
    .querySelector('input')!

beforeEach(() => {
  document.body.append(root)
  mocks.fetchMetricList.mockResolvedValue(list)
  mocks.fetchMetricCatalog.mockResolvedValue(catalog)
  mocks.addCustomMetric.mockResolvedValue({})
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('MetricTypes', () => {
  it('links each metric and its latest measurement, and keeps the built-in ones without data closed', async () => {
    await open('/metric-types')
    expect(links()).toEqual([
      '/metric/weight',
      '/detail/metric/2026-05-03T07%3A00%3A00.000Z%7Cweight%7Cwithings',
      '/metric/grip',
      '/detail/metric/2026-05-03T07%3A00%3A00.000Z%7Cgrip%7Caurboda',
    ])
    expect(root.textContent).toContain('72.4 kg')
    expect(root.textContent).toContain('Built-in, no data yet')
  })

  it('opens every matching group while a search is typed', async () => {
    await open('/metric-types')
    await type(root.querySelector('input[type=search]')!, 'hrv')
    expect(links()).toEqual(['/metric/hrv_rmssd'])
    await type(root.querySelector('input[type=search]')!, 'ldl')
    expect(root.textContent).toContain('LDL cholesterol')
    await type(root.querySelector('input[type=search]')!, 'nothing at all')
    expect(root.textContent).toContain('No matching metrics.')
  })

  it('adds a catalogue metric', async () => {
    await open('/metric-types')
    await type(root.querySelector('input[type=search]')!, 'ldl')
    await act(async () => button('Add').click())
    await settle()
    expect(mocks.addCustomMetric).toHaveBeenCalledWith({
      description: 'LDL cholesterol',
      name: 'ldl_cholesterol',
      unit: 'mmol/L',
    })
    expect(mocks.fetchMetricList).toHaveBeenCalledTimes(2)
  })

  it("points at the metric there is while one is being added, and shows the server's refusal", async () => {
    mocks.addCustomMetric.mockRejectedValue(new Error('That name is taken'))
    await open('/metric-types')
    await act(async () => button('+ Add Metric').click())
    await type(inputOf('Display Name'), 'Weight')
    expect(root.querySelector('.at-suggestions a')?.getAttribute('href')).toBe('/metric/weight')
    expect(button('Add').disabled).toBe(true)
    await type(inputOf('Unit'), 'kg')
    await act(async () => button('Add').click())
    await settle()
    expect(mocks.addCustomMetric).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'weight', unit: 'kg' }),
    )
    expect(root.querySelector('[role=alert]')?.textContent).toBe('That name is taken')
  })

  it('defines a metric again from the address, then opens it', async () => {
    await open('/metric-types?define=grip')
    expect(inputOf('Identifier').value).toBe('grip')
    expect(inputOf('Unit').value).toBe('kg')
    await act(async () => button('Add').click())
    await settle()
    expect(mocks.addCustomMetric).toHaveBeenCalledWith(expect.objectContaining({ name: 'grip', unit: 'kg' }))
    expect(location.pathname).toBe('/metric/grip')
  })
})
