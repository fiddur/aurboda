// @vitest-environment jsdom
import type { DashboardConfig, SharedDashboard, WidgetDataMap } from '@aurboda/api-spec'

import { dashboardPresetConfigs } from '@aurboda/api-spec'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import { h, render } from 'preact'
import { LocationProvider, Route, Router } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Api from '../../state/api'

const mocks = vi.hoisted(() => ({
  auth: { value: {} as { token?: string; user?: string } },
  fetchDashboard: vi.fn(),
  fetchPublicResource: vi.fn(),
  fetchSharedDashboardData: vi.fn(),
  listSharedDashboards: vi.fn(),
  updateSharedDashboard: vi.fn(),
}))
vi.mock('../../state/api', async (importOriginal) => ({ ...(await importOriginal<typeof Api>()), ...mocks }))
vi.mock('../../state/auth', () => mocks)

interface BoardProps {
  config: DashboardConfig
  isEditing: boolean
  onChange: (next: DashboardConfig) => void
  widgetData?: WidgetDataMap
}
const board = vi.hoisted(() => ({ current: null as BoardProps | null }))
vi.mock('../../components/EditableDashboard', () => ({
  EditableDashboard: (props: BoardProps) => {
    board.current = props
    return null
  },
}))

import { PublicResource } from './index'

const share: SharedDashboard = {
  config: { sections: [], version: 1 },
  created_at: '2026-12-01T08:00:00.000Z',
  id: 'one',
  name: 'Training',
  period_fixed: null,
  period_from: null,
  period_lock: 'latest',
  share_url: 'https://aurboda.test/u/maja/abc',
  slug: 'abc',
  updated_at: '2026-12-01T08:00:00.000Z',
  visibility: 'private',
}
const section = (title: string): DashboardConfig['sections'][number] => ({
  id: title,
  title,
  type: 'metrics',
  widgets: [],
})
const home: DashboardConfig = { sections: [section('Today')], version: 1 }

const notFound = { status: 404 } as AxiosResponse

const root = document.createElement('div')
let client: QueryClient
const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (address: string) => {
  history.replaceState(null, '', address)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const routes = h(Router, null, h(Route, { component: PublicResource, path: '/u/:username/:slug' }))
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, routes)), root))
  await settle()
}
const strip = () => root.querySelector('.dashboard-starter-strip')
const press = async (label: string) => {
  await act(async () => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!.click())
  await settle()
}
const cached = () => client.getQueryData<SharedDashboard[]>(['sharedDashboards'])![0]

beforeEach(() => {
  document.body.append(root)
  mocks.auth.value = { token: 'token', user: 'maja' }
  mocks.fetchPublicResource.mockRejectedValue(new AxiosError('', '404', undefined, null, notFound))
  mocks.listSharedDashboards.mockResolvedValue([share])
  mocks.fetchDashboard.mockResolvedValue(home)
  mocks.fetchSharedDashboardData.mockResolvedValue({ period: null, success: true, widget_data: {} })
  mocks.updateSharedDashboard.mockImplementation((_id: string, body: Partial<SharedDashboard>) =>
    Promise.resolve({ ...share, ...body }),
  )
})
afterEach(() => {
  render(null, root)
  root.remove()
  mocks.auth.value = {}
  board.current = null
  vi.clearAllMocks()
})

describe('the owner of a dashboard', () => {
  it('starts editing at ?edit=1 and takes it, and only it, out of the address', async () => {
    const entries = history.length
    await open('/u/maja/abc?edit=1&embed=1')
    expect(board.current?.isEditing).toBe(true)
    expect(location.pathname + location.search).toBe('/u/maja/abc?embed=1')
    expect(history.length).toBe(entries)
  })

  it('looks at it otherwise, without the starters', async () => {
    await open('/u/maja/abc')
    expect(board.current?.isEditing).toBe(false)
    expect(strip()).toBeNull()
  })

  it.each([
    ['Copy of home', home],
    ['Month in data', dashboardPresetConfigs.month_in_data.config],
  ])('fills an empty dashboard with %s and goes on editing', async (label, config) => {
    await open('/u/maja/abc?edit=1')
    expect(strip()).not.toBeNull()
    await press(label)
    expect(mocks.updateSharedDashboard).toHaveBeenCalledExactlyOnceWith(
      'one',
      { config },
      { from_page: expect.any(Function) },
    )
    expect(cached().config).toEqual(config)
    expect(strip()).toBeNull()
    expect(board.current?.isEditing).toBe(true)
  })

  it('keeps a description already written', async () => {
    mocks.listSharedDashboards.mockResolvedValue([
      { ...share, config: { ...share.config, description: 'Mine' } },
    ])
    await open('/u/maja/abc?edit=1')
    await press('Month in data')
    expect(mocks.updateSharedDashboard.mock.calls[0][1].config.description).toBe('Mine')
  })

  it('keeps a description written while the home dashboard is loading', async () => {
    let answer = (_: DashboardConfig) => {}
    mocks.fetchDashboard.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await open('/u/maja/abc?edit=1')
    await press('Copy of home')
    act(() => board.current!.onChange({ ...share.config, description: 'Mine' }))
    await settle()
    answer(home)
    await settle()
    expect(cached().config).toEqual({ ...home, description: 'Mine' })
  })

  it('asks again for data that was asked for before the config was saved', async () => {
    let saved = false
    let answerSave = () => {}
    const reads: (() => void)[] = []
    mocks.updateSharedDashboard.mockImplementation((_id: string, body: Partial<SharedDashboard>) => {
      return new Promise((resolve) => {
        answerSave = () => {
          saved = true
          resolve({ ...share, ...body })
        }
      })
    })
    mocks.fetchSharedDashboardData.mockImplementation(() => {
      const widget_data = saved ? { steps: null } : {}
      return new Promise((resolve) =>
        reads.push(() => resolve({ period: '2026-11', success: true, widget_data })),
      )
    })
    await open('/u/maja/abc?edit=1')
    await press('Month in data')
    expect(reads).toHaveLength(1)
    answerSave()
    await settle()
    expect(reads).toHaveLength(2)
    reads[0]()
    reads[1]()
    await settle()
    expect(board.current?.widgetData).toEqual({ steps: null })
  })

  it('puts the starters away for this visit with Blank, and saves nothing', async () => {
    await open('/u/maja/abc?edit=1')
    await press('Blank')
    expect(strip()).toBeNull()
    expect(board.current?.isEditing).toBe(true)
    expect(mocks.updateSharedDashboard).not.toHaveBeenCalled()
  })

  it('keeps a visibility changed while an edit was being saved', async () => {
    let answer = (_: SharedDashboard) => {}
    mocks.updateSharedDashboard.mockImplementation((_id: string, body: Partial<SharedDashboard>) =>
      body.config ? new Promise((resolve) => (answer = resolve)) : Promise.resolve({ ...share, ...body }),
    )
    await open('/u/maja/abc?edit=1')
    act(() => board.current!.onChange(home))
    mocks.listSharedDashboards.mockResolvedValue([{ ...share, visibility: 'public' }])
    await act(async () => root.querySelector<HTMLButtonElement>('.dashboard-share-button')!.click())
    await act(async () => root.querySelectorAll<HTMLInputElement>('input[type=radio]')[2].click())
    await settle()
    expect(board.current?.config).toEqual(home)

    answer({ ...share, config: home })
    await settle()
    expect(cached()).toMatchObject({ config: home, visibility: 'public' })
    expect(board.current?.isEditing).toBe(true)
  })
})

describe('a visitor', () => {
  it('sees no controls, and ?edit=1 does nothing', async () => {
    mocks.auth.value = {}
    mocks.fetchPublicResource.mockResolvedValue({
      config: share.config,
      name: 'Training',
      success: true,
      type: 'dashboard',
      widget_data: {},
    })
    await open('/u/maja/abc?edit=1')
    expect(root.querySelector('h1')?.textContent).toBe('Training')
    expect(root.querySelector('.dashboard-share')).toBeNull()
    expect(strip()).toBeNull()
    expect(board.current).toBeNull()
    expect(mocks.listSharedDashboards).not.toHaveBeenCalled()
  })
})
