// @vitest-environment jsdom
import type { DashboardConfig, WidgetDataMap } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../state/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchBaseline: vi.fn().mockResolvedValue(null),
  fetchCustomMetrics: vi.fn().mockResolvedValue([]),
}))
vi.mock('../../state/auth', () => ({ auth: { value: { token: 'token' } } }))

import { EditableDashboard } from './index'

const config: DashboardConfig = {
  sections: [
    {
      id: 'metrics',
      title: 'Metrics',
      type: 'metrics',
      widgets: [{ config: { metric: 'hrv_7day', title: 'HRV' }, id: 'hrv', type: 'metric_card' }],
    },
  ],
  version: 1,
}
const periodData: WidgetDataMap = {
  hrv: { data: { count: 7, max: 60, trend_percent: 5, value: 50 }, type: 'metric_card' },
}

function Board({ widgetData }: { widgetData?: WidgetDataMap }) {
  const [isEditing, setIsEditing] = useState(false)
  return h('div', null, [
    h('button', { class: 'pencil', onClick: () => setIsEditing(true) }, 'Edit'),
    h(EditableDashboard, { boardId: 'home', config, isEditing, onChange: () => {}, widgetData }),
  ])
}

const root = document.createElement('div')
const card = () => root.querySelector('.metric-card')

beforeEach(() => void document.body.append(root))
afterEach(() => {
  render(null, root)
  root.remove()
})

describe('EditableDashboard', () => {
  it.each([
    ['live', undefined],
    ['period', periodData],
  ])(
    "links a metric's card of a %s board to its page until the board is edited",
    async (_name, widgetData) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      await act(async () => render(h(QueryClientProvider, { client }, h(Board, { widgetData })), root))
      expect(card()?.tagName).toBe('A')
      expect(card()?.getAttribute('href')).toBe('/metric/hrv_rmssd')

      await act(async () => root.querySelector<HTMLButtonElement>('.pencil')!.click())
      expect(card()?.tagName).toBe('DIV')
      expect(root.querySelector('.widget-edit-controls')).not.toBeNull()
    },
  )
})
