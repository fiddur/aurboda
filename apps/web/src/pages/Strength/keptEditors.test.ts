// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { h, render } from 'preact'
import { LocationProvider, Route, Router, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { kept } = vi.hoisted(() => {
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  return { kept: new Map<string, { data: unknown; saved_at: number }>() }
})
vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../../state/auth', async () => {
  const { signal } = await import('@preact/signals')
  const auth = signal({ token: 'token', user: 'alice' })
  return { auth, storedAuth: () => auth.value }
})
vi.mock('../../state/kept-answers', () => ({
  createKeptAnswers: () => ({
    drop: () => undefined,
    read: async (_user: string, key: string) => kept.get(key),
    write: () => undefined,
  }),
}))

import { PageMain } from '../../components/PageMain'
import { keptQueries, pageRenewal } from '../../state/kept'
import { guardReplacing } from '../../state/replacing'
import { serverReach } from '../../state/server-reach'
import { StrengthPlanEditor } from './PlanEditor'
import { StrengthSession } from './Session'

guardReplacing(axios, pageRenewal)

const sets = (...exercises: string[]) => exercises.map((exercise) => ({ exercise, reps: 5, weight: 100 }))
const plan = (...exercises: string[]) => ({
  id: 'p1',
  muscle_groups: [],
  name: 'Legs',
  note: null,
  planned_for: null,
  sessions: [],
  sets: sets(...exercises),
})
const session = (...exercises: string[]) => ({
  activity_type: 'strength_training',
  data: { sets: sets(...exercises) },
  end_time: '2026-12-29T18:00:00.000Z',
  id: 's1',
  source: 'aurboda',
  start_time: '2026-12-29T17:00:00.000Z',
})

let away = true
const sent = vi.fn<(body: unknown) => void>()
const answer = async (config: InternalAxiosRequestConfig) => {
  if (away) throw new AxiosError('Network Error', 'ERR_NETWORK')
  if (config.method !== 'get') sent(JSON.parse(config.data as string))
  const known: [string, unknown][] = [
    ['/strength-plans/p1', { data: plan('Squat', 'Lunge', 'Calf raise'), success: true }],
    ['/activities/s1', { data: session('Squat', 'Lunge', 'Calf raise'), success: true }],
  ]
  const data = known.find(([path]) => config.url?.includes(path))?.[1] ?? { data: [], success: true }
  return { config, data, headers: {}, status: 200, statusText: '' }
}

const root = document.createElement('div')
let client: QueryClient
let stops: (() => void)[]
const settle = async () => {
  for (let round = 0; round < 6; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const Shell = () =>
  h(
    PageMain,
    { path: useLocation().path } as never,
    h(Router, null, [
      h(Route, { component: StrengthPlanEditor, path: '/strength/plan/:id' }),
      h(Route, { component: StrengthSession, path: '/strength/session/:id' }),
    ]),
  )
const open = async (path: string) => {
  history.replaceState(null, '', path)
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Shell, null))), root))
  await settle()
}
const click = async (name: string) => {
  const button = [...root.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent === name,
  )
  act(() => button!.click())
  await settle()
}
const has = (exercise: string) => root.querySelector(`[aria-label="Remove ${exercise}"]`) !== null
const comeBack = async () => {
  away = false
  await act(() => serverReach.answered())
  await settle()
}

const defaultAdapter = axios.defaults.adapter
beforeEach(async () => {
  document.body.append(root)
  localStorage.clear()
  axios.defaults.adapter = answer
  away = true
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  vi.stubGlobal('scrollTo', () => undefined)
  vi.stubGlobal(
    'confirm',
    vi.fn(() => false),
  )
  client = new QueryClient({
    defaultOptions: { queries: { networkMode: 'always', persister: keptQueries.persister, retry: false } },
  })
  stops = [keptQueries.follow(client), pageRenewal.follow(client)]
  await serverReach.check()
  kept.set('["strength-plan","p1"]', { data: plan('Squat', 'Lunge'), saved_at: 1_000 })
  const { start_time, end_time, ...rest } = session('Squat', 'Lunge')
  kept.set('["entity-detail","activity","s1","strength"]', {
    data: { activity: { ...rest, end_time: new Date(end_time), start_time: new Date(start_time) } },
    saved_at: 1_000,
  })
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

describe.each([
  ['a plan', '/strength/plan/p1'],
  ['a past session', '/strength/session/s1'],
])('%s opened from a kept copy', (_what, path) => {
  it('shows what the server has once it is back', async () => {
    await open(path)
    expect(has('Lunge')).toBe(true)
    expect(has('Calf raise')).toBe(false)
    await comeBack()
    expect(has('Calf raise')).toBe(true)
  })

  it('keeps an exercise removed in it, and asks before that replaces what the server has', async () => {
    await open(path)
    await click('Remove Lunge')
    await click('Remove')
    expect(has('Lunge')).toBe(false)
    await comeBack()
    expect(has('Lunge')).toBe(false)
    await click('Save')
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(sent).not.toHaveBeenCalled()
    vi.mocked(window.confirm).mockReturnValue(true)
    await click('Save')
    expect(sent).toHaveBeenCalledOnce()
  })
})
