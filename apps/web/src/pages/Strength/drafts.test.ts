// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import axios from 'axios'
import { h, render } from 'preact'
import { LocationProvider, Route, Router } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthState } from '../../state/auth'
import type { SessionDraft } from './sessionModel'

const { api } = vi.hoisted(() => {
  // Node's own localStorage, which is off, hides the one of jsdom.
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  return {
    api: {
      addActivity: vi.fn(),
      fetchActivities: vi.fn(),
      fetchActivityById: vi.fn(),
      softDeleteActivity: vi.fn(),
      updateActivity: vi.fn(),
    },
  }
})
vi.mock('../../state/auth', async () => {
  const { signal } = await import('@preact/signals')
  return { auth: signal<AuthState>({}) }
})
vi.mock('../../state/api', async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }))

import { accountStorageFor } from '../../state/account-storage'
import { auth } from '../../state/auth'
import { readLiveDraft, readLogDraft, writeLiveDraft, writeLogDraft } from './draftStorage'
import { StrengthLog, StrengthSession } from './Session'
import { StrengthWorkouts } from './Workouts'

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
let client: QueryClient
const open = async (path: string, user?: string) => {
  render(null, root)
  auth.value = user ? { token: 'token', user } : {}
  history.replaceState(null, '', path)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const pages = [
    h(Route, { component: StrengthSession, path: '/strength/live' }),
    h(Route, { component: StrengthSession, path: '/strength/session/:id' }),
    h(Route, { component: StrengthLog, path: '/strength/log' }),
    h(Route, { component: StrengthWorkouts, path: '/strength/workouts' }),
    h(Route, { component: () => h('p', null, 'elsewhere'), default: true }),
  ]
  act(() =>
    render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Router, null, pages))), root),
  )
  await settle()
}
const nowSignedInAs = async (user: string) => {
  act(() => void (auth.value = { token: 'other', user }))
  await settle()
}
const onServer = (data: object, row: object = {}) => ({
  activity: {
    activity_type: 'strength_training',
    data: { sets: squat.sets, ...data },
    id: 's1',
    source: 'aurboda',
    start_time: new Date(start_time),
    ...row,
  },
})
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

  it('gives way to that of the next account on the same page', async () => {
    writeLiveDraft(live, storageOf('alice'))
    await open('/strength/live', 'alice')
    expect(root.textContent).toContain('Squat')
    await nowSignedInAs('bob')
    expect(root.textContent).not.toContain('Squat')
    expect(readLiveDraft(storageOf('alice'))).toMatchObject(live)
    expect(readLiveDraft(storageOf('bob'))?.blocks).toEqual([])
  })

  it('with unsaved sets comes before another one that is opened', async () => {
    writeLiveDraft({ ...live, id: 's2' }, storageOf('alice'))
    api.fetchActivityById.mockResolvedValue(onServer({ in_progress: true }))
    await open('/strength/session/s1', 'alice')
    expect(root.textContent).toContain('This device holds another session')
    expect(root.querySelector('a.btn-primary')?.getAttribute('href')).toBe('/strength/session/s2')
    expect(readLiveDraft(storageOf('alice'))?.id).toBe('s2')
  })

  it('is no longer kept once it is finished', async () => {
    writeLiveDraft({ ...live, id: 's1' }, storageOf('alice'))
    api.updateActivity.mockResolvedValue(undefined)
    api.fetchActivityById.mockResolvedValue(onServer({ in_progress: true }))
    await open('/strength/session/s1', 'alice')
    expect(root.textContent).toContain('Squat')
    await press('Finish')
    expect(root.textContent).toContain('elsewhere')
    expect(readLiveDraft(storageOf('alice'))).toBeUndefined()
  })
})

describe('a session that was already saved, when a new one is started', () => {
  const saved = { ...live, id: 's1', rev: 1, saved_rev: 1 }
  const notFound = () => new axios.AxiosError('', undefined, undefined, undefined, { status: 404 } as never)
  const discarded = onServer({ in_progress: true }, { deleted_at: '2026-12-29T18:00:00Z' })
  const start = async (draft: SessionDraft) => {
    writeLiveDraft(draft, storageOf('alice'))
    await open('/strength/live', 'alice')
  }
  const isNew = () => {
    expect(location.pathname).toBe('/strength/live')
    expect(root.textContent).not.toContain('Squat')
    const kept = readLiveDraft(storageOf('alice'))
    expect(kept).toMatchObject({ blocks: [] })
    expect(kept?.id).toBeUndefined()
  }

  it('makes room when it was finished on another device', async () => {
    api.fetchActivityById.mockResolvedValue(onServer({}))
    await start(saved)
    isNew()
  })

  it.each([
    ['discarded', () => api.fetchActivityById.mockResolvedValue(discarded)],
    ['deleted for good', () => api.fetchActivityById.mockRejectedValue(notFound())],
  ])('makes room when it was %s on another device', async (_case, server) => {
    server()
    await start(saved)
    isNew()
  })

  it.each<[string, SessionDraft, () => void]>([
    ['it goes on', saved, () => api.fetchActivityById.mockResolvedValue(onServer({ in_progress: true }))],
    [
      'the server gives no answer',
      saved,
      () => api.fetchActivityById.mockRejectedValue(new Error('offline')),
    ],
    ['it has unsaved sets', { ...saved, rev: 2 }, () => api.fetchActivityById.mockResolvedValue(discarded)],
  ])('stays when %s', async (_case, draft, server) => {
    server()
    await start(draft)
    expect(location.pathname).toBe('/strength/session/s1')
    expect(readLiveDraft(storageOf('alice'))).toMatchObject({ id: 's1', blocks: [{ exercise: 'Squat' }] })
  })

  it('does not come back to life on its own page when it was discarded on another device', async () => {
    api.fetchActivityById.mockResolvedValue(discarded)
    writeLiveDraft(saved, storageOf('alice'))
    await open('/strength/session/s1', 'alice')
    expect(root.textContent).toBe('This session is deleted.')
  })
})

describe('a session finished on another device while this one has unsaved sets', () => {
  const unsaved = {
    ...live,
    blocks: [{ ...squat, sets: [...squat.sets, { exercise: 'Squat', reps: 8, weight: 90 }] }],
    id: 's1',
    rev: 2,
    saved_rev: 1,
  }
  beforeEach(async () => {
    api.fetchActivityById.mockResolvedValue(onServer({}, { end_time: new Date('2026-12-29T18:00:00Z') }))
    writeLiveDraft(unsaved, storageOf('alice'))
    await open('/strength/live', 'alice')
  })

  it('opens with a word about them', () => {
    expect(root.textContent).toContain('never saved: 1 exercise, 2 sets')
    expect(root.textContent).toContain('it replaces the sets shown below')
    expect(root.textContent).not.toContain('90 kg × 8')
  })

  it('can be saved with them, and they are kept until that is done', async () => {
    await press('Edit that version')
    expect(root.textContent).toContain('90 kg × 8')
    expect(root.textContent).not.toContain('never saved')
    await press('Save')
    expect(readLiveDraft(storageOf('alice'))).toEqual(unsaved)

    api.updateActivity.mockResolvedValue(undefined)
    await press('Save')
    expect(api.updateActivity.mock.lastCall?.[1].data.sets).toHaveLength(2)
    expect(readLiveDraft(storageOf('alice'))).toBeUndefined()
  })

  it('keeps them when the version of the server is saved', async () => {
    api.updateActivity.mockResolvedValue(undefined)
    await press('Save')
    expect(root.textContent).toContain('elsewhere')
    expect(readLiveDraft(storageOf('alice'))).toEqual(unsaved)
  })

  it('can only drop them when it cannot be edited here', async () => {
    api.fetchActivityById.mockResolvedValue(onServer({}, { source: 'garmin' }))
    await open('/strength/session/s1', 'alice')
    expect(root.textContent).toContain('never saved')
    expect(root.textContent).not.toContain('Edit that version')
    expect(root.textContent).not.toContain('it replaces')
    await press('Delete it')
    expect(readLiveDraft(storageOf('alice'))).toBeUndefined()
  })

  it.each([
    ['all sets here are saved', { ...unsaved, saved_rev: 2 }],
    ['the unsaved ones are of another session', { ...unsaved, id: 's2' }],
  ])('says nothing when %s', async (_case, draft) => {
    writeLiveDraft(draft, storageOf('alice'))
    await open('/strength/session/s1', 'alice')
    expect(root.textContent).toContain('Edit session')
    expect(root.textContent).not.toContain('never saved')
  })

  it.each([['Delete it'], ['Edit that version', 'Save']])(
    'leaves alone what another tab has started since: %s %s',
    async (...choices) => {
      api.updateActivity.mockResolvedValue(undefined)
      const newer = { ...unsaved, id: 's2' }
      writeLiveDraft(newer, storageOf('alice'))
      for (const choice of choices) await press(choice)
      expect(root.textContent).not.toContain('never saved')
      expect(readLiveDraft(storageOf('alice'))).toEqual(newer)
    },
  )

  it('does not bring them back once they are dropped, when the session is then discarded elsewhere', async () => {
    await press('Delete it')
    api.fetchActivityById.mockResolvedValue(onServer({}, { deleted_at: '2026-12-29T19:00:00Z' }))
    await act(() => client.refetchQueries())
    await settle()
    expect(root.textContent).toBe('This session is deleted.')
    expect(readLiveDraft(storageOf('alice'))).toBeUndefined()
  })

  it('can do without them', async () => {
    await press('Delete it')
    expect(root.textContent).not.toContain('never saved')
    expect(root.textContent).toContain('Edit session')
    expect(readLiveDraft(storageOf('alice'))).toBeUndefined()
  })
})

it('discarding from the Workouts page clears it', async () => {
  writeLiveDraft({ ...live, blocks: [], id: 's1', saved_rev: 1 }, storageOf('alice'))
  api.fetchActivities.mockResolvedValue([onServer({ in_progress: true }).activity])
  api.softDeleteActivity.mockResolvedValue(undefined)
  vi.stubGlobal('confirm', () => true)
  await open('/strength/workouts', 'alice')
  await press('Discard')
  expect(api.softDeleteActivity).toHaveBeenCalledWith('s1')
  expect(readLiveDraft(storageOf('alice'))).toBeUndefined()
})

describe('the form for a past session', () => {
  const form = { blocks: [squat], date: '2026-12-28', minutes: '45', time: '17:00' }

  it('gives way to that of the next account on the same page', async () => {
    writeLogDraft(form, storageOf('alice'))
    await open('/strength/log', 'alice')
    await nowSignedInAs('bob')
    expect(root.textContent).not.toContain('Squat')
    expect(readLogDraft(storageOf('alice'))).toEqual(form)
    expect(readLogDraft(storageOf('bob'))?.blocks).toEqual([])
  })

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
