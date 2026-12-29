// @vitest-environment jsdom
import type { MeasurementsPage } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  deleteMetricPoint: vi.fn(),
  fetchCustomMetrics: vi.fn(),
  fetchMeasurements: vi.fn(),
  fetchMetricCatalog: vi.fn(),
  fetchMetricList: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)

import { DerivedMeasurementsSection, MeasurementsSection } from './Measurements'

const measurement = (minute: string, source: string, metric = 'weight') => {
  const time = `2026-05-03T07:${minute}.000Z`
  return { id: `${time}|${metric}|${source}`, source, time, value: 72 }
}
const page = (over: Partial<MeasurementsPage> = {}): MeasurementsPage => ({
  measurements: [measurement('30:41', 'withings'), measurement('10:00', 'lab_report')],
  metric: 'weight',
  next_cursor: null,
  sources: ['lab_report', 'withings'],
  unit: 'kg',
  ...over,
})

const root = document.createElement('div')
const scrollIntoView = vi.fn()
const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const show = async (
  address: string,
  section: ComponentChildren = h(MeasurementsSection, { aboveSettled: true, metric: 'weight', unit: 'kg' }),
) => {
  history.replaceState(null, '', address)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, section)), root))
  await settle()
}
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)
const change = async (selector: string, value: string) => {
  const input = root.querySelector<HTMLInputElement>(selector)!
  input.value = value
  await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
  await settle()
}

beforeEach(() => {
  document.body.append(root)
  Element.prototype.scrollIntoView = scrollIntoView
  mocks.fetchMeasurements.mockResolvedValue(page())
  mocks.deleteMetricPoint.mockResolvedValue(undefined)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('MeasurementsSection', () => {
  it('lists the latest measurements as links and stays where the page opened', async () => {
    await show('/metric/weight')
    expect(mocks.fetchMeasurements).toHaveBeenCalledWith('weight', {
      cursor: undefined,
      limit: 50,
      source: undefined,
      until: undefined,
    })
    expect([...root.querySelectorAll('li a')].map((a) => a.getAttribute('href'))).toEqual([
      '/detail/metric/2026-05-03T07%3A30%3A41.000Z%7Cweight%7Cwithings',
      '/detail/metric/2026-05-03T07%3A10%3A00.000Z%7Cweight%7Clab_report',
    ])
    expect(root.textContent).toContain(':30:41')
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('offers to delete a value, not one that belongs to a report', async () => {
    await show('/metric/weight')
    const rows = [...root.querySelectorAll('li')]
    expect(rows.map((row) => row.querySelectorAll('button').length)).toEqual([1, 0])
    await act(async () => rows[0]!.querySelector('button')!.click())
    expect(mocks.deleteMetricPoint).not.toHaveBeenCalled()
    await act(async () => rows[0]!.querySelector('button')!.click())
    await settle()
    expect(mocks.deleteMetricPoint).toHaveBeenCalledWith('weight', '2026-05-03T07:30:41.000Z', 'withings')
    expect(mocks.fetchMeasurements).toHaveBeenCalledTimes(2)
  })

  it('opens at the date in the address, and keeps the filters there', async () => {
    await show('/metric/weight?embed=1&date=2026-05-03&time=09%3A15')
    expect(mocks.fetchMeasurements.mock.lastCall?.[1].until).toBe(
      new Date(2026, 4, 3, 9, 15, 59, 999).toISOString(),
    )
    expect(scrollIntoView).toHaveBeenCalledTimes(1)

    await change('select', 'withings')
    expect(mocks.fetchMeasurements.mock.lastCall?.[1].source).toBe('withings')
    expect(Object.fromEntries(new URLSearchParams(location.search))).toEqual({
      date: '2026-05-03',
      embed: '1',
      source: 'withings',
      time: '09:15',
    })

    await act(async () => button('Latest')!.click())
    await settle()
    expect(location.search).toBe('?embed=1')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it('goes on to older ones', async () => {
    mocks.fetchMeasurements.mockResolvedValueOnce(page({ next_cursor: 'older' }))
    mocks.fetchMeasurements.mockResolvedValueOnce(page({ measurements: [measurement('01:00', 'withings')] }))
    await show('/metric/weight')
    await act(async () => button('Show older')!.click())
    await settle()
    expect(mocks.fetchMeasurements.mock.lastCall?.[1].cursor).toBe('older')
    expect(root.querySelectorAll('li')).toHaveLength(3)
    expect(button('Show older')).toBeUndefined()
  })

  it('says that there are none, and offers no delete for a calculated metric', async () => {
    mocks.fetchMeasurements.mockResolvedValue(page({ measurements: [], sources: [] }))
    await show('/metric/weight?date=2026-05-03')
    expect(root.textContent).toContain('No measurements up to 2026-05-03.')

    mocks.fetchMeasurements.mockResolvedValue(
      page({ measurements: [measurement('30:00', 'aurboda', 'fitness_score')], sources: ['aurboda'] }),
    )
    render(null, root)
    await show(
      '/metric/fitness_score',
      h(MeasurementsSection, { aboveSettled: true, metric: 'fitness_score', unit: '' }),
    )
    expect(root.querySelectorAll('li')).toHaveLength(1)
    expect(root.querySelectorAll('li button')).toHaveLength(0)
  })
})

describe('DerivedMeasurementsSection', () => {
  it('leads to the measurements it comes from, at the same day', async () => {
    await show(
      '/metric/hrv_sleep?date=2026-05-03',
      h(DerivedMeasurementsSection, { aboveSettled: true, derivedFrom: 'hrv_rmssd', metric: 'hrv_sleep' }),
    )
    expect(root.textContent).toContain('These are the readings of HRV (RMSSD) during sleep.')
    expect(root.querySelector('a')?.getAttribute('href')).toBe(
      '/metric/hrv_rmssd?date=2026-05-03#measurements',
    )
    expect(mocks.fetchMeasurements).not.toHaveBeenCalled()
  })
})
