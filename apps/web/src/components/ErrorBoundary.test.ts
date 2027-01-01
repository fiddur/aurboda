// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import { h, render } from 'preact'
import { lazy, LocationProvider, Route, Router, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ kept: new Map<string, { data: unknown; saved_at: number }>() }))
vi.mock('../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../state/auth', () => {
  const auth = { value: { token: 't', user: 'alice' } }
  return { auth, storedAuth: () => auth.value }
})
vi.mock('../state/kept-answers', () => ({
  createKeptAnswers: () => ({
    drop: () => undefined,
    read: async (_user: string, key: string) => mocks.kept.get(key),
    remove: async (_user: string, key: string) => void mocks.kept.delete(key),
    write: () => undefined,
  }),
}))

import { keptQueries } from '../state/kept'
import { serverReach } from '../state/server-reach'
import { ErrorBoundary } from './ErrorBoundary'

type List = { rows: string[] }
let away = true
const answers = vi.fn(async (): Promise<List> => {
  if (away) throw new AxiosError('Network Error', 'ERR_NETWORK')
  return { rows: ['new'] }
})
const useList = (key: string) => useQuery({ queryFn: answers, queryKey: [key] })

const mounts = vi.fn()
const Page = () => {
  const { data, error } = useList('list')
  mounts()
  if (error) return h('p', {}, 'No connection')
  return h('p', {}, data ? data.rows.join() : 'Loading')
}
const Row = ({ row }: { row: { name: string } }) => h('li', {}, row.name.trim())
const Rows = () => {
  const { data } = useQuery({
    queryFn: async () => (await answers()).rows.map((name) => ({ name })),
    queryKey: ['rows'],
  })
  if (!data) return h('p', {}, 'No connection')
  return h(
    'ul',
    {},
    data.map((row) => h(Row, { row })),
  )
}
const Broken = () => {
  mounts()
  throw new Error('a mistake')
}
const Menu = () => h('nav', {}, useList('menu').data?.rows.join())
const Fine = () => h('p', {}, 'Fine')
const Late = lazy(async () => Fine)

let goTo: (path: string) => void
const Shell = () => {
  const { path, route } = useLocation()
  goTo = route
  return [
    h(Menu, {}),
    h(
      ErrorBoundary,
      { path } as never,
      h(Router, null, [
        h(Route, { component: Page, path: '/list' }),
        h(Route, { component: Rows, path: '/rows' }),
        h(Route, { component: Broken, path: '/broken' }),
        h(Route, { component: Fine, path: '/fine' }),
        h(Route, { component: Late as typeof Fine, path: '/late' }),
      ]),
    ),
  ]
}

const root = document.createElement('div')
const WRONG = 'Something went wrong with this page. Reload'
let client: QueryClient
let stop: () => void
const settle = async () => {
  for (let round = 0; round < 6; round++) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)))
  }
}
const open = async (path: string) => {
  history.replaceState(null, '', path)
  await act(() =>
    render(
      h(
        QueryClientProvider,
        { client },
        h(LocationProvider, null, h(ErrorBoundary, null as never, h(Shell, null))),
      ),
      root,
    ),
  )
  await settle()
}
const page = () => root.querySelector('p')?.textContent
const keep = (key: string, data: unknown) => mocks.kept.set(JSON.stringify([key]), { data, saved_at: 1 })

beforeEach(async () => {
  document.body.append(root)
  mocks.kept.clear()
  away = true
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  vi.stubGlobal('scrollTo', () => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mounts.mockClear()
  client = new QueryClient({
    defaultOptions: {
      queries: { networkMode: 'always', persister: keptQueries.persister, retry: false },
    },
  })
  stop = keptQueries.follow(client)
  await serverReach.check()
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  stop()
  keptQueries.drop()
  client.clear()
  serverReach.answered()
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  it('shows a page as it is, also one whose code comes later', async () => {
    keep('list', { rows: ['a', 'b'] })
    await open('/list')
    expect(page()).toBe('a,b')
    await act(() => goTo('/late'))
    await settle()
    expect(page()).toBe('Fine')
    expect(console.error).not.toHaveBeenCalled()
  })

  it('deletes a kept copy that a page cannot show, and mounts it anew without it', async () => {
    keep('list', { items: [] })
    keep('menu', { rows: ['Menu'] })
    keep('other', { rows: [] })
    await open('/list')
    expect(page()).toBe('No connection')
    expect([...mocks.kept.keys()]).toEqual(['["other"]'])
    expect(console.error).toHaveBeenCalledOnce()
    away = false
    await act(() => serverReach.answered())
    await settle()
    expect(page()).toBe('new')
  })

  it('does so too where several rows fail at once', async () => {
    keep('rows', [{ title: 'a' }, { title: 'b' }, { title: 'c' }])
    await open('/rows')
    expect(page()).toBe('No connection')
    expect(console.error).toHaveBeenCalledTimes(3)
    expect(mocks.kept.size).toBe(0)
  })

  it('says so when that does not help, with the menu still there', async () => {
    keep('menu', { rows: ['Menu'] })
    await open('/fine')
    expect(root.querySelector('nav')!.textContent).toBe('Menu')
    await act(() => goTo('/broken'))
    await settle()
    expect(root.querySelector('nav')).not.toBeNull()
    expect(page()).toBe(WRONG)
    expect(mounts.mock.calls.length).toBeLessThanOrEqual(4)
  })

  it('does not try again where nothing shown was kept, and lets the next page be', async () => {
    away = false
    await act(() => serverReach.answered())
    await open('/broken')
    expect(page()).toBe(WRONG)
    const mounted = mounts.mock.calls.length
    await settle()
    expect(mounts).toHaveBeenCalledTimes(mounted)
    expect(vi.mocked(console.error).mock.calls).toEqual([[new Error('a mistake')]])
    await act(() => goTo('/fine'))
    await settle()
    expect(page()).toBe('Fine')
    await act(() => goTo('/broken'))
    await settle()
    expect(page()).toBe(WRONG)
  })

  it('does the same for what is around the page', async () => {
    keep('menu', { items: [] })
    await open('/fine')
    expect(page()).toBe('Fine')
    expect(root.querySelector('nav')!.textContent).toBe('')
    expect(mocks.kept.size).toBe(0)
  })
})
