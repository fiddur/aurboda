// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' } },
  fetchActivityTypeCatalog: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => mocks)

import { ActivityTypes } from './index'

const root = document.createElement('div')

beforeEach(() => {
  mocks.fetchActivityTypeCatalog.mockResolvedValue({ entries: [], groups: [], version: '1' })
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([
    {
      color: '#ff0000',
      display_category: 'wellness',
      display_name: 'Sauna',
      is_builtin: false,
      name: 'sauna',
      show_on_timeline: true,
    },
  ])
})
afterEach(() => {
  render(null, root)
  vi.clearAllMocks()
})

describe('ActivityTypes', () => {
  it('leads from the name to the overview and from Edit to the settings', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    act(() => render(h(QueryClientProvider, { client }, h(ActivityTypes, null)), root))
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))))

    const links = [...root.querySelectorAll('.at-row a')].map((a) => [a.textContent, a.getAttribute('href')])
    expect(links).toEqual([
      ['Sauna', '/activity-type/sauna'],
      ['Edit', '/activity-type/sauna?tab=settings'],
    ])
  })
})
