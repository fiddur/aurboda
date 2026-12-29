// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  deleteMetricPoint: vi.fn(),
  fetchCustomMetrics: vi.fn(),
  fetchMetricCatalog: vi.fn(),
  fetchMetricList: vi.fn(),
  fetchMetricTimeSeriesWithSource: vi.fn(),
  updateMeasurement: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('./NotesSection', () => ({ NotesSection: () => null }))

import { MetricContent } from './MetricContent'

const time = new Date(2026, 4, 3, 14, 30, 41)
const idOf = (metric: string, source: string) => `${time.toISOString()}|${metric}|${source}`

const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const show = async (metric: string, source: string) => {
  const entityId = idOf(metric, source)
  history.replaceState(null, '', `/detail/metric/${encodeURIComponent(entityId)}`)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() =>
    render(
      h(QueryClientProvider, { client }, h(LocationProvider, null, h(MetricContent, { entityId }))),
      root,
    ),
  )
  await settle()
}
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)
const click = async (element: HTMLElement | undefined | null) => {
  await act(async () => element!.click())
  await settle()
}
const type = (label: string, value: string) =>
  act(async () => {
    const input = root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const edit = () => click(root.querySelector<HTMLButtonElement>('.btn-edit'))

beforeEach(() => {
  document.body.append(root)
  mocks.fetchCustomMetrics.mockResolvedValue([])
  mocks.fetchMetricCatalog.mockResolvedValue({ entries: [], groups: [], version: '' })
  mocks.fetchMetricTimeSeriesWithSource.mockImplementation(async (metric: string) =>
    ['withings', 'aurboda', 'lab_report', 'health_connect_aggregate'].map((source) => ({
      metric,
      source,
      time,
      value: 72.4,
    })),
  )
  mocks.updateMeasurement.mockResolvedValue({ id: idOf('weight', 'aurboda'), success: true })
  mocks.deleteMetricPoint.mockResolvedValue(undefined)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('MetricContent', () => {
  it('edits a synced value into one of the user, sending only what changed', async () => {
    await show('weight', 'withings')
    await edit()
    expect(root.textContent).toContain('Saving stores your own value in its place.')
    await type('Value', '71.5')
    await click(button('Save'))
    expect(mocks.updateMeasurement).toHaveBeenCalledWith(
      'weight',
      { source: 'withings', time: time.toISOString() },
      { new_value: 71.5 },
    )
    expect(location.pathname).toBe(`/detail/metric/${encodeURIComponent(idOf('weight', 'aurboda'))}`)
  })

  it('only closes the form when nothing changed', async () => {
    await show('weight', 'aurboda')
    await edit()
    expect(root.textContent).not.toContain('Saving stores your own value')
    await click(button('Save'))
    expect(mocks.updateMeasurement).not.toHaveBeenCalled()
    expect(button('Save')).toBeUndefined()
  })

  it('keeps the form open with the reason when saving fails', async () => {
    await show('weight', 'withings')
    await edit()
    await type('Value', '')
    await click(button('Save'))
    expect(root.querySelector('[role=alert]')?.textContent).toBe('Give a number as the value')
    expect(button('Save')).toBeDefined()
  })

  it("deletes after a question, then shows that day's measurements", async () => {
    await show('weight', 'withings')
    await click(button('Delete'))
    expect(mocks.deleteMetricPoint).not.toHaveBeenCalled()
    await click(button('Delete'))
    expect(mocks.deleteMetricPoint).toHaveBeenCalledWith('weight', time.toISOString(), 'withings')
    expect(location.pathname + location.search).toBe('/metric/weight?date=2026-05-03')
  })

  it('has no actions for calculated values and values of another record', async () => {
    await show('fitness_score', 'aurboda')
    expect(root.querySelectorAll('button')).toHaveLength(0)
    expect(root.textContent).toContain('Calculated by Aurboda')

    await show('ldl_cholesterol', 'lab_report')
    expect(root.querySelectorAll('button')).toHaveLength(0)
    expect(root.textContent).toContain('This value comes from a lab report.')
    expect([...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toContain('/reports')
  })

  it('offers only to delete a synced value of a metric counted per day', async () => {
    await show('steps', 'health_connect_aggregate')
    expect(root.querySelector('.btn-edit')).toBeNull()
    expect(button('Delete')).toBeDefined()
    expect(root.textContent).toContain('counted per day, so a synced value cannot be changed')

    await show('steps', 'aurboda')
    expect(root.querySelector('.btn-edit')).not.toBeNull()
  })

  it('says that calories may be calculated again', async () => {
    await show('calories_active', 'aurboda')
    expect(root.textContent).not.toContain('Aurboda calculates calories')
    await edit()
    expect(root.textContent).toContain('Aurboda calculates calories from your heart rate')
  })

  it('says that a measurement does not exist, and leads to the ones that do', async () => {
    await show('weight', 'oura')
    expect(root.textContent).toContain('There is no such measurement')
    expect(root.querySelectorAll('button')).toHaveLength(0)
    expect([...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toContain(
      '/metric/weight?date=2026-05-03',
    )
  })
})
