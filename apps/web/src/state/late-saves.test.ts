// @vitest-environment jsdom
import type { DashboardConfig, Goal, UserSettingsResponse } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { h, render } from 'preact'
import { lazy, LocationProvider, Route, Router, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SaveOptions } from './replacing'

const { kept } = vi.hoisted(() => {
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  return { kept: new Map<string, { data: unknown; saved_at: number }>() }
})
vi.mock('../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('./auth', async () => {
  const { signal } = await import('@preact/signals')
  const auth = signal({ token: 'token', user: 'alice' })
  return { auth, storedAuth: () => auth.value }
})
vi.mock('./kept-answers', () => ({
  createKeptAnswers: () => ({
    drop: () => undefined,
    read: async (_user: string, key: string) => kept.get(key),
    write: () => undefined,
  }),
}))

import { JournalContextSettings } from '../components/JournalContextSettings'
import { PageMain } from '../components/PageMain'
import { useDashboardDraft } from '../components/useDashboardDraft'
import { useSaveMenuSettings } from '../components/useMenuSettings'
import { GoalEditor } from '../pages/Goals/GoalEditor'
import { MealDetail } from '../pages/Meals/MealDetail'
import { fetchDashboard, fetchUserSettings, saveDashboard } from './api'
import { keptQueries, pageRenewal } from './kept'
import { guardReplacing } from './replacing'
import { serverReach } from './server-reach'

guardReplacing(axios, pageRenewal)

const meal = (...foods: string[]) => ({
  food_items: foods.map((name) => ({ food_item_id: name, name, quantity: 1, unit: 'g' })),
  id: 'm1',
  meal_type: 'lunch',
  time: '2026-12-29T12:00:00.000Z',
})
const steps = (min: number): Goal => ({ goal_type: 'metric', id: 'g1', metric: 'steps', min, window: '7d' })
const settings = (min: number, ...kinds: string[]) => ({
  goals: [steps(min)],
  journal_context: kinds.map((kind) => ({ id: kind, kind })),
  success: true,
})
const board = (...titles: string[]) => ({ sections: titles.map((title) => ({ id: title, title })) })

let away = true
let serverGoal = steps(10_000)
let hold: Promise<unknown> | undefined
const sent = vi.fn<(url: string, body: unknown) => void>()
const answer = async (config: InternalAxiosRequestConfig) => {
  if (away) throw new AxiosError('Network Error', 'ERR_NETWORK')
  const url = config.url!.replace('http://api.test', '')
  if (config.method !== 'get') {
    sent(url, JSON.parse(config.data as string))
    await hold
  }
  const known: Record<string, unknown> = {
    '/dashboard': { dashboard: board('One', 'Two', 'Newer') },
    '/journal-context': { data: { date: '2026-12-29', items: [] }, success: true },
    '/meals/m1': { data: meal('Egg', 'Toast', 'Milk'), success: true },
    '/user/settings': {
      ...settings(10_000, 'moon', 'weather', 'training_load'),
      goals: [serverGoal],
    },
  }
  return { config, data: known[url] ?? { data: [], success: true }, headers: {}, status: 200, statusText: '' }
}

const Context = () => {
  const { data } = useQuery({ queryFn: fetchUserSettings, queryKey: ['userSettings'] })
  return data ? h(JournalContextSettings, { date: '2026-12-29', settings: data }) : null
}
const Menu = () => {
  const { data } = useQuery({ queryFn: fetchUserSettings, queryKey: ['userSettings'] })
  const save = useSaveMenuSettings()
  return data
    ? h(
        'button',
        { onClick: () => void (save({ hidden_pages: ['/a'] }), save({ hidden_pages: ['/a', '/b'] })) },
        'Hide',
      )
    : null
}
const Goals = () => {
  const { data } = useQuery({ queryFn: fetchUserSettings, queryKey: ['userSettings'] })
  const goal = data?.goals?.[0]
  const nothing = () => undefined
  return goal
    ? h(GoalEditor, {
        goal,
        label: 'Steps',
        onCancel: nothing,
        onDeleted: nothing,
        onLateOutcome: nothing,
        onSaved: nothing,
        onUnsavedChange: nothing,
      })
    : null
}
const boardPages: unknown[] = []
const Board = () => {
  const { data } = useQuery({ queryFn: fetchDashboard, queryKey: ['dashboard'] })
  const save = (_key: string, config: DashboardConfig, options: SaveOptions) => {
    boardPages.push(options.from_page?.())
    return saveDashboard(config, options)
  }
  const draft = useDashboardDraft('home', save, { onError: () => undefined, onSaved: () => undefined })
  return data
    ? h(
        'button',
        { onClick: () => void (draft.submit(data), draft.submit({ ...data, sections: [] })) },
        'Edit',
      )
    : null
}
const Other = () => h('p', {}, 'Other')
const notLoaded = () =>
  lazy(() => new Promise<typeof Other>((resolve) => setTimeout(() => resolve(Other), 5)))
let Late = notLoaded()

const root = document.createElement('div')
let client: QueryClient
let stops: (() => void)[]
let goTo: (path: string) => void
const settle = async () => {
  for (let round = 0; round < 6; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const Shell = () => {
  const { path, route } = useLocation()
  goTo = route
  return h(
    PageMain,
    { path } as never,
    h(Router, null, [
      h(Route, { component: MealDetail, path: '/meals/:id' }),
      h(Route, { component: Context, path: '/context' }),
      h(Route, { component: Menu, path: '/menu' }),
      h(Route, { component: Board, path: '/board' }),
      h(Route, { component: Goals, path: '/goals' }),
      h(Route, { component: Other, path: '/other' }),
      h(Route, { component: Late as typeof Other, path: '/late' }),
    ]),
  )
}
const open = async (path: string) => {
  history.replaceState(null, '', path)
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Shell, null))), root))
  await settle()
}
const click = (name: string) =>
  act(() =>
    [...root.querySelectorAll('button')]
      .find((b) => b.getAttribute('aria-label') === name || b.textContent === name)!
      .click(),
  )
const leave = async (to = '/other') => {
  await act(() => goTo(to))
  await settle()
  expect(root.textContent).toBe('Other')
}
const comeBack = async () => {
  away = false
  await act(() => serverReach.answered())
  await settle()
}

const defaultAdapter = axios.defaults.adapter
beforeEach(async () => {
  document.body.append(root)
  localStorage.clear()
  kept.clear()
  axios.defaults.adapter = answer
  away = true
  serverGoal = steps(10_000)
  hold = undefined
  Late = notLoaded()
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  vi.stubGlobal('scrollTo', () => undefined)
  vi.stubGlobal(
    'confirm',
    vi.fn(() => false),
  )
  client = new QueryClient({
    defaultOptions: {
      mutations: { networkMode: 'always' },
      queries: { networkMode: 'always', persister: keptQueries.persister, retry: false, staleTime: 60_000 },
    },
  })
  stops = [keptQueries.follow(client), pageRenewal.follow(client)]
  await serverReach.check()
  const known: [unknown[], unknown][] = [
    [['meal', 'm1'], { ...meal('Egg', 'Toast'), time: new Date('2026-12-29T12:00:00.000Z') }],
    [['userSettings'], settings(8_000, 'moon', 'weather') as Partial<UserSettingsResponse>],
    [['dashboard'], board('One', 'Two')],
  ]
  for (const [key, data] of known) kept.set(JSON.stringify(key), { data, saved_at: 1_000 })
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  stops.forEach((stop) => stop())
  client.clear()
  serverReach.answered()
  axios.defaults.adapter = defaultAdapter
  sent.mockClear()
})

describe('an edit that is saved as its page goes', () => {
  // A page that has to be loaded first is the address's page before the one before it is gone.
  it.each([
    ['a meal', '/meals/m1', '×', '/other'],
    ['a meal', '/meals/m1', '×', '/late'],
    ['the context line', '/context', 'Move down', '/other'],
    ['the context line', '/context', 'Move down', '/late'],
  ])('asks before %s made from a kept copy replaces a newer one', async (_what, path, edit, next) => {
    await open(path)
    await click(edit)
    await comeBack()
    expect(sent).not.toHaveBeenCalled()
    await leave(next)
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(sent).not.toHaveBeenCalled()
  })

  it.each([
    ['a meal', '/meals/m1', '×'],
    ['the context line', '/context', 'Move down'],
  ])('sends %s without a word where the page came from the server', async (_what, path, edit) => {
    await comeBack()
    await open(path)
    await click(edit)
    await leave()
    expect(sent).toHaveBeenCalledOnce()
    expect(window.confirm).not.toHaveBeenCalled()
  })
})

describe('an edited goal', () => {
  const edit = async () => {
    const window = [...root.querySelectorAll('input')].find((input) => input.value === '7d')!
    await act(() => {
      window.value = '30d'
      window.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const submit = async () => {
    await act(() => root.querySelector('form')!.requestSubmit())
    await settle()
  }

  it('asks before what it was in a kept copy replaces a newer one', async () => {
    await open('/goals')
    await edit()
    await comeBack()
    await submit()
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(sent).not.toHaveBeenCalledWith('/user/settings', expect.anything())
  })

  it('asks too where the page came from the server and the goal has changed since', async () => {
    await comeBack()
    await open('/goals')
    await edit()
    serverGoal = steps(12_000)
    await submit()
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(root.textContent).toContain('Not saved, since')
    expect(client.getQueryData<UserSettingsResponse>(['userSettings'])?.goals).toEqual([steps(12_000)])
    vi.mocked(window.confirm).mockReturnValueOnce(true)
    await submit()
    expect(sent).toHaveBeenCalledWith('/user/settings', {
      goals: [{ ...steps(10_000), window: '30d' }],
    })
  })

  it.each([
    ['the page came from the server', false],
    ['only other settings have changed since the copy it came from', true],
  ])('is saved without a word where %s', async (_case, fromCopy) => {
    kept.set(JSON.stringify(['userSettings']), { data: settings(10_000, 'moon'), saved_at: 1_000 })
    if (!fromCopy) await comeBack()
    await open('/goals')
    await edit()
    if (fromCopy) await comeBack()
    await submit()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(sent).toHaveBeenCalledWith('/user/settings', {
      goals: [{ ...steps(10_000), window: '30d' }],
    })
  })
})

describe('an edit that waits for the one before it', () => {
  it('goes by the page it was made in: the menu', async () => {
    await open('/menu')
    let probed: (response: Response) => void = () => undefined
    const probe = new Promise<Response>((resolve) => (probed = resolve))
    vi.stubGlobal('fetch', () => probe)
    await click('Hide')
    await leave()
    away = false
    probed(new Response('{}'))
    await settle()
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(sent).not.toHaveBeenCalled()
  })

  it('goes by the page it was made in: a dashboard', async () => {
    await comeBack()
    await open('/board')
    let release: () => void = () => undefined
    hold = new Promise<void>((resolve) => (release = resolve))
    const page = pageRenewal.visit()
    await click('Edit')
    await leave()
    expect(boardPages).toEqual([page])
    release()
    await settle()
    expect(sent).toHaveBeenCalledTimes(2)
    expect(boardPages[1]).toBe(page)
    expect(pageRenewal.visit()).not.toBe(page)
  })
})
