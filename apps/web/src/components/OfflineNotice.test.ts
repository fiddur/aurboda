// @vitest-environment jsdom
import { signal } from '@preact/signals'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  check: vi.fn(async () => false),
  reachable: undefined as unknown,
  shownFrom: undefined as unknown,
}))
vi.mock('../config', () => ({ API_URL: 'https://aurboda.example/api' }))
vi.mock('../state/server-reach', () => ({
  serverReach: {
    check: mocks.check,
    get reachable() {
      return mocks.reachable
    },
  },
}))
vi.mock('../state/kept', () => ({
  keptQueries: {
    get shownFrom() {
      return mocks.shownFrom
    },
  },
}))

import { useMissingPage } from '../state/missing-page'
import { loadedWhen, offlineText, shownState as shownStateOf } from './offline-notice'
import { OfflineNotice } from './OfflineNotice'

const reachable = signal(true)
const shownFrom = signal<ReadonlyMap<string, number>>(new Map())
mocks.reachable = reachable
mocks.shownFrom = shownFrom

const today = (hours: number, minutes: number) => new Date(new Date().setHours(hours, minutes, 0, 0))

let root: HTMLElement
let client: QueryClient
beforeEach(() => {
  reachable.value = true
  shownFrom.value = new Map()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = document.createElement('div')
  document.body.append(root)
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  client.clear()
  vi.clearAllMocks()
})

const Uses = ({ name, load }: { name: string; load: () => Promise<unknown> }) => {
  useQuery({ queryFn: load, queryKey: [name] })
  return null
}
const fails = () => Promise.reject(new Error('no answer'))
const loads = async () => 'data'

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)))
const show = async (queries: Record<string, () => Promise<unknown>> = {}) => {
  await act(() =>
    render(
      h(
        QueryClientProvider,
        { client },
        h(OfflineNotice, { path: '/goals' }),
        Object.entries(queries).map(([name, load]) => h(Uses, { key: name, load, name })),
      ),
      root,
    ),
  )
  await settle()
}
const notice = () => root.querySelector('[role="status"]')
const text = () => notice()?.querySelector('p')?.textContent
const button = () => notice()?.querySelector('button') as HTMLButtonElement

describe('OfflineNotice', () => {
  it('says nothing while the server answers', async () => {
    await show({ goals: loads })
    expect(notice()).toBeNull()
  })

  it('says since when what the page shows is, by the oldest kept copy, and goes by itself', async () => {
    shownFrom.value = new Map([
      ['["goals"]', today(0, 7).getTime()],
      ['["streaks"]', today(0, 5).getTime()],
      ['["left"]', today(0, 1).getTime()],
    ])
    await show({ goals: loads, never: fails, streaks: loads })
    await act(() => void (reachable.value = false))
    expect(text()).toBe('No connection to aurboda.example. Showing what was loaded at 00:05.')
    await act(() => void (reachable.value = true))
    expect(notice()).toBeNull()
  })

  it('says that nothing is kept of a page when only what is around it is there', async () => {
    reachable.value = false
    await show({ goals: fails, userSettings: loads })
    expect(text()).toBe(
      'No connection to aurboda.example. Nothing of this page is kept on this device, so there is nothing to show yet.',
    )
  })

  it('does not say that anything is shown of a page whose code could not be loaded', async () => {
    reachable.value = false
    const Missing = () => {
      useMissingPage(true)
      return null
    }
    await act(() =>
      render(
        h(QueryClientProvider, { client }, [
          h(OfflineNotice, { path: '/goals' }),
          h(Uses, { load: loads, name: 'userSettings' }),
          h(Missing, {}),
        ]),
        root,
      ),
    )
    await settle()
    expect(text()).toBe('No connection to aurboda.example.')
  })

  it('follows the page to another one', async () => {
    reachable.value = false
    await show({ goals: fails })
    expect(text()).toContain('Nothing of this page')
    shownFrom.value = new Map([['["sleep"]', today(0, 3).getTime()]])
    await show({ sleep: loads })
    expect(text()).toContain('loaded at 00:03')
  })

  it('tries again when asked to', async () => {
    let answer: (reached: boolean) => void = () => undefined
    mocks.check.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    reachable.value = false
    await show()
    expect(button().textContent).toBe('Try again')
    await act(() => button().click())
    expect(mocks.check).toHaveBeenCalledOnce()
    expect(button().textContent).toBe('Trying…')
    expect(button().disabled).toBe(true)
    await act(async () => answer(false))
    expect(button().textContent).toBe('Try again')
  })
})

describe('shownState', () => {
  const shownState = (
    active: Parameters<typeof shownStateOf>[0],
    kept: ReadonlyMap<string, number>,
    path = '/goals',
  ) => shownStateOf(active, kept, path)
  const query = (name: string, state: object) =>
    ({
      queryHash: name,
      queryKey: name.split(' '),
      state: { data: undefined, dataUpdatedAt: 0, status: 'pending', ...state },
    }) as never
  const has = { data: 1, dataUpdatedAt: 50, status: 'success' }

  it('waits while the page is still asking', () => {
    expect(shownState([], new Map())).toBe('waiting')
    expect(shownState([query('goals', {}), query('userSettings', has)], new Map())).toBe('waiting')
  })

  it('goes by when the page itself loaded what it shows when no kept copy was needed', () => {
    expect(
      shownState([query('goals', has), query('sleep', { ...has, dataUpdatedAt: 40 })], new Map()),
    ).toEqual({
      since: 40,
    })
  })

  it.each<[string, string]>([
    ['/settings', 'userSettings'],
    ['/data-sources/weather', 'userSettings'],
    ['/activity-types', 'activityTypeDefinitions'],
    ['/activity-type/running', 'activityTypeDefinitions'],
    ['/notifications', 'notifications pages'],
  ])('%s shows something where only its %s are kept', (path, name) => {
    const active = [query('myEmail', { status: 'error' }), query(name, has)]
    expect(shownState(active, new Map([[name, 7]]), path)).toEqual({ since: 7 })
  })

  it('does not take the newest notifications, or the settings elsewhere, for the page', () => {
    const failed = query('auditLog', { status: 'error' })
    const active = [failed, query('notifications latest', has), query('userSettings', has)]
    expect(shownState(active, new Map(), '/audit-log')).toBe('nothing')
    expect(shownState(active, new Map(), '/settings/other')).toBe('nothing')
  })

  it('takes the settings page by the settings, which it is made of', () => {
    expect(shownState([query('userSettings', has)], new Map([['userSettings', 7]]))).toEqual({ since: 7 })
  })

  it('dates the page by its own queries before those around it', () => {
    const page = [query('goals', has), query('userSettings', has)]
    const since = (kept: [string, number][]) => shownState(page, new Map(kept))
    const settings: [string, number] = ['userSettings', 10]
    expect(since([settings, ['goals', 30]])).toEqual({ since: 30 })
    expect(since([settings])).toEqual({ since: 10 })
  })

  it('knows no time for what was put there without one', () => {
    const state = shownState([query('goals', { ...has, dataUpdatedAt: 0 })], new Map())
    expect(offlineText('host', state, new Date())).toBe(
      'No connection to host. Showing what was loaded before.',
    )
  })
})

describe('loadedWhen', () => {
  const now = new Date(2026, 0, 2, 12, 0)
  it.each<[Date, string]>([
    [new Date(2026, 0, 2, 9, 5), 'at 09:05'],
    [new Date(2026, 0, 1, 22, 10), 'yesterday at 22:10'],
    [new Date(2025, 11, 28, 22, 10), '28 Dec 2025 at 22:10'],
  ])('%s is "%s"', (at, expected) => {
    expect(loadedWhen(at, now)).toBe(expected)
  })

  it('leaves out this year', () => {
    expect(loadedWhen(new Date(2026, 0, 2, 22, 10), new Date(2026, 5, 1))).toBe('2 Jan at 22:10')
  })
})
