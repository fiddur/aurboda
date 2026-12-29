// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import axios from 'axios'
import { h, render } from 'preact'
import { LocationProvider, Route, Router } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthState } from '../../state/auth'

const { api, auth } = vi.hoisted(() => {
  // Node's own localStorage, which is off, hides the one of jsdom.
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  return {
    api: { addActivity: vi.fn(), fetchActivityById: vi.fn(), updateActivity: vi.fn() },
    auth: { value: {} as AuthState },
  }
})
vi.mock('../../state/auth', () => ({ auth }))
vi.mock('../../state/api', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }))

import { accountStorageFor } from '../../state/account-storage'
import { readLiveDraft, readLogDraft, writeLiveDraft, writeLogDraft } from './draftStorage'
import { StrengthLog, StrengthSession } from './Session'

const squat = {
  exercise: 'Squat',
  id: 'b1',
  planned: [],
  sets: [{ exercise: 'Squat', reps: 5, weight: 100 }],
}
const start_time = '2026-12-29T17:00:00.000Z'
const live = { blocks: [squat], current_block_id: 'b1', rev: 1, saved_rev: 0, start_time }

const storageOf = (user: string) => accountStorageFor(localStorage, user)
const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (path: string, user?: string) => {
  render(null, root)
  auth.value = user ? { token: 'token', user } : {}
  history.replaceState(null, '', path)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const pages = [
    h(Route, { component: StrengthSession, path: '/strength/live' }),
    h(Route, { component: StrengthSession, path: '/strength/session/:id' }),
    h(Route, { component: StrengthLog, path: '/strength/log' }),
    h(Route, { component: () => h('p', null, 'elsewhere'), default: true }),
  ]
  act(() =>
    render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Router, null, pages))), root),
  )
  await settle()
}
const press = async (label: string) => {
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent === label)
  act(() => button?.click())
  await settle()
}

beforeEach(() => {
  document.body.append(root)
  localStorage.clear()
  axios.defaults.adapter = () => Promise.reject(new Error('no server in this test'))
  api.addActivity.mockRejectedValue(new Error('offline'))
  api.updateActivity.mockRejectedValue(new Error('offline'))
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.resetAllMocks()
})

describe('a live session', () => {
  it('is kept for its account from the start, and while it cannot be saved', async () => {
    await open('/strength/live', 'alice')
    expect(root.textContent).toContain('not saved yet')
    expect(readLiveDraft(storageOf('alice'))?.blocks).toEqual([])
    expect(Object.keys(localStorage)).toEqual(['aurboda_strength_live.alice'])
  })

  it('goes on for its account and is not offered to another one', async () => {
    writeLiveDraft(live, storageOf('alice'))
    await open('/strength/live', 'bob')
    expect(root.textContent).not.toContain('Squat')
    await open('/strength/live', 'alice')
    expect(root.textContent).toContain('Squat')
    expect(readLiveDraft(storageOf('alice'))?.blocks[0].sets).toHaveLength(1)
  })

  it('is kept with a set as soon as that is logged', async () => {
    writeLiveDraft({ ...live, create_attempted: true }, storageOf('alice'))
    await open('/strength/live', 'alice')
    act(() => root.querySelector('form')!.requestSubmit())
    expect(readLiveDraft(storageOf('alice'))?.blocks[0].sets).toHaveLength(2)
  })

  it('is no longer kept once it is finished', async () => {
    writeLiveDraft({ ...live, id: 's1' }, storageOf('alice'))
    api.updateActivity.mockResolvedValue(undefined)
    api.fetchActivityById.mockResolvedValue({
      activity: {
        activity_type: 'strength_training',
        data: { in_progress: true, sets: [] },
        id: 's1',
        start_time: new Date(start_time),
      },
    })
    await open('/strength/session/s1', 'alice')
    expect(root.textContent).toContain('Squat')
    await press('Finish')
    expect(root.textContent).toContain('elsewhere')
    expect(readLiveDraft(storageOf('alice'))).toBeUndefined()
  })
})

describe('the form for a past session', () => {
  const form = { blocks: [squat], date: '2026-12-28', minutes: '45', time: '17:00' }

  it('is kept for its account until it is saved, and not offered to another one', async () => {
    writeLogDraft(form, storageOf('alice'))
    await open('/strength/log', 'bob')
    expect(root.textContent).not.toContain('Squat')
    expect(readLogDraft(storageOf('bob'))?.blocks).toEqual([])

    await open('/strength/log', 'alice')
    await press('Save')
    expect(root.textContent).toContain('The session could not be saved')
    expect(readLogDraft(storageOf('alice'))).toEqual(form)

    api.addActivity.mockResolvedValue({ data: { id: 'a1' }, success: true })
    await press('Save')
    expect(root.textContent).toContain('elsewhere')
    expect(readLogDraft(storageOf('alice'))).toBeUndefined()
  })
})

it.each(['/strength/live', '/strength/log', '/strength/session/s1'])(
  '%s asks to log in first, since sets have nowhere to go without an account',
  async (path) => {
    await open(path)
    expect(root.textContent).toContain('Please log in')
    expect(localStorage).toHaveLength(0)
  },
)
