// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import { h, render } from 'preact'
import { LocationProvider, Route, Router } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { api, kept } = vi.hoisted(() => {
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  return {
    api: { fetchActivityById: vi.fn(), updateActivity: vi.fn() },
    kept: new Map<string, { data: unknown; saved_at: number }>(),
  }
})
vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../../state/auth', async () => {
  const { signal } = await import('@preact/signals')
  const auth = signal({ token: 'token', user: 'alice' })
  return { auth, storedAuth: () => auth.value }
})
vi.mock('../../state/api', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }))
vi.mock('../../state/kept-answers', () => ({
  createKeptAnswers: () => ({
    drop: () => undefined,
    read: async (_user: string, key: string) => kept.get(key),
    write: () => undefined,
  }),
}))

import { accountStorageFor } from '../../state/account-storage'
import { keptQueries } from '../../state/kept'
import { serverReach } from '../../state/server-reach'
import { readLiveDraft, writeLiveDraft } from './draftStorage'
import { StrengthSession } from './Session'

const sets = (count: number) =>
  Array.from({ length: count }, () => ({ exercise: 'Squat', reps: 5, weight: 100 }))
const start_time = '2026-12-29T17:00:00.000Z'
const session = (count: number, data: object = { in_progress: true }) => ({
  activity: {
    activity_type: 'strength_training',
    data: { sets: sets(count), ...data },
    id: 's1',
    source: 'aurboda',
    start_time: new Date(start_time),
  },
})
const saved = {
  blocks: [{ exercise: 'Squat', id: 'b1', planned: [], sets: sets(8) }],
  current_block_id: 'b1',
  id: 's1',
  rev: 8,
  saved_rev: 8,
  start_time,
}

const storage = accountStorageFor(localStorage, 'alice')
const draftSets = () => readLiveDraft(storage)?.blocks[0]?.sets.length
const root = document.createElement('div')
let client: QueryClient
let stop: () => void
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (path: string) => {
  history.replaceState(null, '', path)
  act(() =>
    render(
      h(
        QueryClientProvider,
        { client },
        h(LocationProvider, null, [
          h(Router, null, [
            h(Route, { component: StrengthSession, path: '/strength/live' }),
            h(Route, { component: StrengthSession, path: '/strength/session/:id' }),
          ]),
        ]),
      ),
      root,
    ),
  )
  await settle()
}
const logSet = async () => {
  act(() => root.querySelector('form')!.requestSubmit())
  await settle()
}

beforeEach(async () => {
  document.body.append(root)
  localStorage.clear()
  kept.clear()
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  api.fetchActivityById.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'))
  api.updateActivity.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'))
  client = new QueryClient({
    defaultOptions: { queries: { networkMode: 'always', persister: keptQueries.persister, retry: false } },
  })
  stop = keptQueries.follow(client)
  await serverReach.check()
  kept.set('["entity-detail","activity","s1","strength"]', { data: session(3), saved_at: 1_000 })
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  stop()
  client.clear()
  serverReach.answered()
  vi.resetAllMocks()
})

describe('a session on a device whose kept copy has fewer sets', () => {
  it.each(['/strength/session/s1', '/strength/live'])('goes on from its draft at %s', async (path) => {
    writeLiveDraft(saved, storage)
    await open(path)
    expect(location.pathname).toBe('/strength/session/s1')
    expect(draftSets()).toBe(8)
    await logSet()
    expect(draftSets()).toBe(9)
    expect(api.updateActivity.mock.lastCall?.[1].data.sets).toHaveLength(9)
  })

  it('does not go on without a draft until the server has said what it has', async () => {
    await open('/strength/session/s1')
    expect(root.textContent).toContain('without a connection')
    expect(readLiveDraft(storage)).toBeUndefined()
    api.fetchActivityById.mockResolvedValue(session(9))
    await act(() => serverReach.answered())
    await settle()
    expect(root.querySelector('form')).not.toBeNull()
    expect(draftSets()).toBe(9)
  })
})
