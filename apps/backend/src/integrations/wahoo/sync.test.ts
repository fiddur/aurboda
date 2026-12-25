import { describe, expect, test, vi } from 'vitest'

import type { SyncState, WahooHistory, WahooWorkoutOutcome, WahooWorkoutRecord } from '../../db/index.ts'
import type { ServerSideActivityFileImports } from '../../services/archive-imports/server-side.ts'
import type { WahooAnswer, WahooRateLimit, WahooWorkout, WahooWorkoutPage } from './client.ts'

import {
  createWahooAppHold,
  importWahooWebhookWorkout,
  isWahooWebhookFileUrl,
  syncWahooWorkouts,
  WAHOO_MAX_PAGES_PER_PASS,
  WAHOO_PAGE_SIZE,
  wahooImportPath,
  type WahooSyncDeps,
  workoutNeedsWork,
} from './sync.ts'

const NOW = new Date('2026-06-01T12:00:00Z')
const plenty: WahooRateLimit = { limit: 200, remaining: 150, resetAt: new Date(NOW.getTime() + 60_000) }

const apiError = (status: number, rateLimit: WahooRateLimit = {}) =>
  Object.assign(new Error(`Wahoo API ${status}`), { name: 'WahooApiError', rateLimit, status, summary: '' })

/** Workouts with ids from `first` down, newest first as Wahoo lists them. */
const workouts = (first: number, count: number): WahooWorkout[] =>
  Array.from({ length: count }, (_, i) => ({ id: first - i, name: `Ride ${first - i}` }))

const record = (
  outcome: WahooWorkoutOutcome,
  extra: Partial<WahooWorkoutRecord> = {},
): WahooWorkoutRecord => ({
  attempts: 0,
  outcome,
  updated_at: NOW,
  workout_id: 0,
  ...extra,
})

const setup = ({
  connected = true,
  pages = [] as (WahooWorkout[] | Error)[],
  total = undefined as number | undefined,
  listLimits = [] as WahooRateLimit[],
  detail = (id: number): WahooAnswer<WahooWorkout> | Error => ({
    body: { id, name: `Ride ${id}`, workout_summary: { file: { url: `https://cdn.example/${id}.fit` } } },
    rateLimit: plenty,
  }),
  rows = new Map<number, WahooWorkoutRecord>(),
  state = null as SyncState | null,
  importFile = (async () => ({
    ok: true,
    outcome: 'imported',
  })) as ServerSideActivityFileImports['importFile'],
  downloadFile = async (url: string) => new TextEncoder().encode(url),
  history = { complete: false, next_page: 1 } as WahooHistory,
  mappedWahooUserId = '60462' as string | null,
  getUser = async (): Promise<WahooAnswer<{ id: number }>> => ({ body: { id: 60462 }, rateLimit: plenty }),
  appHold = createWahooAppHold(),
} = {}) => {
  const order: string[] = []
  const histories: WahooHistory[] = []
  const states: SyncState[] = []
  const queue = [...pages]
  const limits = [...listLimits]
  const imports: ServerSideActivityFileImports = {
    complete: vi.fn(async () => {
      order.push('complete')
    }),
    importFile: vi.fn(async (user, runId, path, bytes) => {
      order.push(`import ${path}`)
      return importFile(user, runId, path, bytes)
    }),
    recordFailed: vi.fn(async (_user, _run, key) => {
      order.push(`failed ${key}`)
    }),
    start: vi.fn(async () => {
      order.push('start')
      return 'run-1'
    }),
  }
  const deps: WahooSyncDeps = {
    appHold,
    auditInfo: vi.fn(),
    auditWarn: vi.fn(),
    client: {
      downloadFile: vi.fn(downloadFile),
      getAccessToken: vi.fn(async () => 'tok'),
      getUser: vi.fn(async () => {
        order.push('user')
        return getUser()
      }),
      getWorkout: vi.fn(async (_token: string, id: number) => {
        order.push(`detail ${id}`)
        const answer = detail(id)
        if (answer instanceof Error) throw answer
        return answer
      }),
      isConnected: vi.fn(async () => connected),
      listWorkouts: vi.fn(async (_token: string, page: number): Promise<WahooAnswer<WahooWorkoutPage>> => {
        order.push(`list ${page}`)
        const next = queue.shift() ?? []
        if (next instanceof Error) throw next
        return {
          body: { page, per_page: WAHOO_PAGE_SIZE, total, workouts: next },
          rateLimit: limits.shift() ?? plenty,
        }
      }),
    },
    getHistory: vi.fn(async () => history),
    getMappedWahooUserId: vi.fn(async () => mappedWahooUserId),
    getSyncState: vi.fn(async () => state),
    getUsernameByWahooUserId: vi.fn(async (): Promise<string | null> => null),
    getWorkouts: vi.fn(
      async (_user: string, ids: number[]) =>
        new Map(
          ids.flatMap((id): [number, WahooWorkoutRecord][] => (rows.has(id) ? [[id, rows.get(id)!]] : [])),
        ),
    ),
    imports,
    now: () => NOW,
    saveWahooUserMapping: vi.fn(async () => {}),
    setHistory: vi.fn(async (_user, h) => {
      histories.push(h)
    }),
    setWorkoutOutcome: vi.fn(async (_user, id, outcome) => {
      order.push(`settle ${id} ${outcome}`)
    }),
    upsertSyncState: vi.fn(async (_user, s) => {
      states.push(s)
    }),
  }
  return { deps, histories, imports, order, states }
}

describe('workoutNeedsWork', () => {
  test('a workout never seen, failed under three times, or without a file for under three days', () => {
    expect(workoutNeedsWork(undefined, NOW)).toBe(true)
    expect(workoutNeedsWork(record('imported'), NOW)).toBe(false)
    expect(workoutNeedsWork(record('failed', { attempts: 2 }), NOW)).toBe(true)
    expect(workoutNeedsWork(record('failed', { attempts: 3 }), NOW)).toBe(false)
    expect(workoutNeedsWork(record('no_file', { updated_at: new Date('2026-05-30T12:00:00Z') }), NOW)).toBe(
      true,
    )
    expect(workoutNeedsWork(record('no_file', { updated_at: new Date('2026-05-29T11:00:00Z') }), NOW)).toBe(
      false,
    )
  })
})

describe('isWahooWebhookFileUrl', () => {
  test.each([
    'https://wahooligan.com/7.fit',
    'https://cdn.wahooligan.com/7.fit',
    'https://CDN.Wahooligan.com/7',
  ])('takes %s', (url) => expect(isWahooWebhookFileUrl(url)).toBe(true))

  test.each([
    ['another domain ending the same', 'https://evilwahooligan.com/7.fit'],
    ['a domain that starts with it', 'https://wahooligan.com.evil.example/7.fit'],
    ['an internal host', 'https://localhost/7.fit'],
    ['http', 'http://cdn.wahooligan.com/7.fit'],
    ['a username', 'https://user@cdn.wahooligan.com/7.fit'],
    ['a password', 'https://:pass@cdn.wahooligan.com/7.fit'],
    ['a port', 'https://cdn.wahooligan.com:8443/7.fit'],
    ['no URL', 'not a url'],
  ])('refuses %s', (_name, url) => expect(isWahooWebhookFileUrl(url)).toBe(false))
})

describe('wahooImportPath', () => {
  test('names the file by id and a cleaned name', () => {
    expect(wahooImportPath({ id: 12, name: 'Morning / ride\n' })).toBe('wahoo/12 Morning ride.fit')
    expect(wahooImportPath({ id: 12, name: null })).toBe('wahoo/12.fit')
  })
})

describe('syncWahooWorkouts', () => {
  test('answers not_connected without a grant and touches nothing', async () => {
    const { deps, states } = setup({ connected: false })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('not_connected')
    expect(states).toEqual([])
  })

  test('a first sync walks every page, importing each page oldest first, in one run', async () => {
    const { deps, histories, imports, order, states } = setup({
      pages: [workouts(32, WAHOO_PAGE_SIZE), workouts(2, 2)],
      total: 32,
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toEqual({
      status: 'success',
      workouts_failed: 0,
      workouts_found: 32,
      workouts_imported: 32,
      workouts_without_file: 0,
    })
    expect(imports.start).toHaveBeenCalledTimes(1)
    expect(imports.start).toHaveBeenCalledWith('alice', 'wahoo')
    expect(order.slice(0, 5)).toEqual([
      'list 1',
      'detail 3',
      'start',
      'import wahoo/3 Ride 3.fit',
      'settle 3 imported',
    ])
    expect(order.indexOf('settle 32 imported')).toBeLessThan(order.indexOf('list 2'))
    expect(order.slice(order.indexOf('list 2'), order.indexOf('list 2') + 2)).toEqual(['list 2', 'detail 1'])
    expect(order.at(-1)).toBe('complete')
    expect(histories).toEqual([{ complete: true, next_page: 3 }])
    expect(deps.client.downloadFile).toHaveBeenCalledWith('https://cdn.example/3.fit', expect.any(Number), {
      followRedirects: true,
    })
    expect(states.at(0)?.status).toBe('syncing')
    expect(states.at(-1)).toEqual({
      data_type: 'workouts',
      last_sync_time: NOW,
      provider: 'wahoo',
      status: 'idle',
    })
  })

  test('with the history complete, stops listing at the first page where every workout is settled', async () => {
    const rows = new Map(workouts(99, 2 * WAHOO_PAGE_SIZE - 1).map((w) => [w.id, record('imported')]))
    const { deps, histories, order } = setup({
      history: { complete: true, next_page: 9 },
      pages: [workouts(100, WAHOO_PAGE_SIZE), workouts(70, WAHOO_PAGE_SIZE), workouts(40, WAHOO_PAGE_SIZE)],
      rows,
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result.workouts_found).toBe(1)
    expect(order).toEqual([
      'list 1',
      'detail 100',
      'start',
      'import wahoo/100 Ride 100.fit',
      'settle 100 imported',
      'list 2',
      'complete',
    ])
    expect(histories).toEqual([])
  })

  test('with the history not complete, goes on from the stored page after the settled one', async () => {
    const rows = new Map(workouts(100, WAHOO_PAGE_SIZE).map((w) => [w.id, record('imported')]))
    const { deps, histories, order } = setup({
      history: { complete: false, next_page: 4 },
      pages: [workouts(100, WAHOO_PAGE_SIZE), workouts(10, 2)],
      rows,
    })
    await syncWahooWorkouts('alice', deps)
    expect(vi.mocked(deps.client.listWorkouts).mock.calls.map(([, page]) => page)).toEqual([1, 4])
    expect(order).toContain('settle 9 imported')
    expect(histories).toEqual([{ complete: true, next_page: 5 }])
  })

  test('opens no run when nothing is new', async () => {
    const rows = new Map([[5, record('imported')]])
    const { deps, imports } = setup({ pages: [[{ id: 5 }]], rows })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('success')
    expect(imports.start).not.toHaveBeenCalled()
    expect(deps.client.getWorkout).not.toHaveBeenCalled()
  })

  test('a workout without a file yet is settled as no_file without a run, and imported once it has one', async () => {
    const first = setup({
      detail: (id) => ({ body: { id, workout_summary: null }, rateLimit: plenty }),
      pages: [[{ id: 9 }]],
    })
    const result = await syncWahooWorkouts('alice', first.deps)
    expect(result.workouts_without_file).toBe(1)
    expect(first.order).toEqual(['list 1', 'detail 9', 'settle 9 no_file'])
    expect(first.imports.start).not.toHaveBeenCalled()

    const later = setup({
      pages: [[{ id: 9 }]],
      rows: new Map([[9, record('no_file', { updated_at: new Date('2026-05-31T12:00:00Z') })]]),
    })
    await syncWahooWorkouts('alice', later.deps)
    expect(later.order).toContain('settle 9 imported')
  })

  test('a failed workout is tried again until its third failure', async () => {
    const failing = setup({
      importFile: async () => ({ ok: true, outcome: 'failed' }),
      pages: [[{ id: 4 }, { id: 3 }]],
      rows: new Map([
        [4, record('failed', { attempts: 2 })],
        [3, record('failed', { attempts: 3 })],
      ]),
    })
    const result = await syncWahooWorkouts('alice', failing.deps)
    expect(result.workouts_failed).toBe(1)
    expect(failing.deps.client.getWorkout).toHaveBeenCalledTimes(1)
    expect(failing.order).toContain('settle 4 failed')
  })

  describe('a failed workout on a page past the first', () => {
    const settledPage = (first: number) =>
      workouts(first, WAHOO_PAGE_SIZE).map((w): [number, WahooWorkoutRecord] => [w.id, record('imported')])
    const failFor = (id: number) => async (url: string) => {
      if (url.endsWith(`/${id}.fit`)) throw new Error('CDN 503')
      return new Uint8Array([1])
    }
    const threePages = () => [workouts(100, WAHOO_PAGE_SIZE), workouts(70, WAHOO_PAGE_SIZE), workouts(40, 2)]
    const listed = (deps: WahooSyncDeps) =>
      vi.mocked(deps.client.listWorkouts).mock.calls.map(([, page]) => page)

    test('keeps the history on its page, and the next pass lists that page and tries it again', async () => {
      const first = setup({
        downloadFile: failFor(55),
        history: { complete: false, next_page: 2 },
        pages: threePages(),
        rows: new Map(settledPage(100)),
      })
      const result = await syncWahooWorkouts('alice', first.deps)
      expect(result).toMatchObject({ status: 'success', workouts_failed: 1, workouts_imported: 31 })
      expect(listed(first.deps)).toEqual([1, 2, 3])
      expect(first.histories.at(-1)).toEqual({ complete: false, next_page: 2 })
      expect(first.histories.every((h) => h.next_page === 2 && !h.complete)).toBe(true)

      const second = setup({
        history: { complete: false, next_page: 2 },
        pages: threePages(),
        rows: new Map([
          ...settledPage(100),
          ...settledPage(70),
          [55, record('failed', { attempts: 1 })],
          [40, record('imported')],
          [39, record('imported')],
        ]),
      })
      const again = await syncWahooWorkouts('alice', second.deps)
      expect(again).toMatchObject({ workouts_found: 1, workouts_imported: 1 })
      expect(listed(second.deps)).toEqual([1, 2, 3])
      expect(second.order).toContain('settle 55 imported')
      expect(second.histories.at(-1)).toEqual({ complete: true, next_page: 4 })
    })

    test('lets the history move on after its third failure', async () => {
      const { deps, histories } = setup({
        downloadFile: failFor(55),
        history: { complete: false, next_page: 2 },
        pages: threePages(),
        rows: new Map([...settledPage(100), ...settledPage(70), [55, record('failed', { attempts: 2 })]]),
      })
      await syncWahooWorkouts('alice', deps)
      expect(histories).toEqual([
        { complete: false, next_page: 3 },
        { complete: true, next_page: 4 },
      ])
    })

    test('reopens a complete history at its page when the walk from page 1 met it', async () => {
      const { deps, histories } = setup({
        downloadFile: failFor(100),
        history: { complete: true, next_page: 9 },
        pages: [
          workouts(130, WAHOO_PAGE_SIZE),
          workouts(100, WAHOO_PAGE_SIZE),
          workouts(70, WAHOO_PAGE_SIZE),
        ],
        rows: new Map([...settledPage(99), ...settledPage(69)]),
      })
      await syncWahooWorkouts('alice', deps)
      expect(listed(deps)).toEqual([1, 2, 3])
      expect(histories).toEqual([{ complete: false, next_page: 2 }])
    })

    test('a failure on page 1 stores nothing: every pass lists that page', async () => {
      const { deps, histories } = setup({
        downloadFile: failFor(100),
        history: { complete: true, next_page: 9 },
        pages: [workouts(100, WAHOO_PAGE_SIZE), workouts(70, WAHOO_PAGE_SIZE)],
        rows: new Map([...settledPage(99), ...settledPage(69)]),
      })
      await syncWahooWorkouts('alice', deps)
      expect(histories).toEqual([])
    })

    test('a workout without a file does not hold the page', async () => {
      const { deps, histories } = setup({
        detail: (id) => ({
          body: {
            id,
            workout_summary: id === 55 ? {} : { file: { url: `https://cdn.example/${id}.fit` } },
          },
          rateLimit: plenty,
        }),
        history: { complete: false, next_page: 2 },
        pages: threePages(),
        rows: new Map(settledPage(100)),
      })
      const result = await syncWahooWorkouts('alice', deps)
      expect(result.workouts_without_file).toBe(1)
      expect(histories).toEqual([
        { complete: false, next_page: 3 },
        { complete: true, next_page: 4 },
      ])
    })
  })

  test('a download that fails records the workout as failed in the run and goes on', async () => {
    const { deps, order } = setup({
      downloadFile: async (url) => {
        if (url.endsWith('/2.fit')) throw new Error('CDN 404')
        return new Uint8Array([1])
      },
      pages: [[{ id: 2 }, { id: 1 }]],
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toMatchObject({ status: 'success', workouts_failed: 1, workouts_imported: 1 })
    expect(order).toContain('failed wahoo:2')
    expect(order).toContain('settle 2 failed')
  })

  test('a workout Wahoo refuses is failed, an unauthorised pass is an error', async () => {
    const refused = setup({ detail: () => apiError(404), pages: [[{ id: 1 }]] })
    expect(await syncWahooWorkouts('alice', refused.deps)).toMatchObject({
      status: 'success',
      workouts_failed: 1,
    })

    const unauthorised = setup({ detail: () => apiError(401), pages: [[{ id: 1 }]] })
    const result = await syncWahooWorkouts('alice', unauthorised.deps)
    expect(result.status).toBe('error')
    expect(unauthorised.states.at(-1)).toMatchObject({ auth_failed_at: NOW, status: 'error' })
    expect(unauthorised.deps.setWorkoutOutcome).not.toHaveBeenCalled()
  })

  test('stops when the rate limit runs low and stores when to go on', async () => {
    const resetAt = new Date(NOW.getTime() + 240_000)
    let calls = 0
    const { deps, order, states } = setup({
      detail: (id) => {
        calls++
        return {
          body: { id, workout_summary: { file: { url: `https://cdn.example/${id}.fit` } } },
          rateLimit: { remaining: calls === 1 ? 5 : 2, resetAt },
        }
      },
      pages: [[{ id: 3 }, { id: 2 }, { id: 1 }]],
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toMatchObject({ retry_after: resetAt, status: 'rate_limited', workouts_imported: 2 })
    expect(order).not.toContain('detail 3')
    expect(order.at(-1)).toBe('complete')
    expect(states.at(-1)).toEqual({
      data_type: 'workouts',
      error_message: 'Rate limited by the Wahoo API',
      last_sync_time: NOW,
      provider: 'wahoo',
      retry_after: resetAt,
      status: 'rate_limited',
    })
    expect(deps.auditInfo).toHaveBeenCalled()
  })

  test("a rate-limit stop holds every user's pass until it passes", async () => {
    const resetAt = new Date(NOW.getTime() + 60_000)
    const appHold = createWahooAppHold()
    const alice = setup({ appHold, pages: [apiError(429, { remaining: 0, resetAt })] })
    expect((await syncWahooWorkouts('alice', alice.deps)).status).toBe('rate_limited')
    expect(appHold.until()).toEqual(resetAt)

    const bob = setup({ appHold, pages: [workouts(5, 5)] })
    expect(await syncWahooWorkouts('bob', bob.deps)).toMatchObject({
      retry_after: resetAt,
      status: 'skipped',
    })
    expect(bob.deps.client.listWorkouts).not.toHaveBeenCalled()
    expect(bob.states).toEqual([])
  })

  test('a server-wide hold that has passed lets the pass run', async () => {
    const appHold = createWahooAppHold()
    appHold.holdUntil(new Date(NOW.getTime() - 1))
    const { deps } = setup({ appHold })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('success')
  })

  test('a 429 while listing keeps the settled pages and stores the page to go on from', async () => {
    const resetAt = new Date(NOW.getTime() + 60_000)
    const { deps, histories, states } = setup({
      pages: [workouts(40, WAHOO_PAGE_SIZE), apiError(429, { remaining: 0, resetAt })],
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toMatchObject({
      retry_after: resetAt,
      status: 'rate_limited',
      workouts_found: 30,
      workouts_imported: 30,
    })
    expect(histories).toEqual([{ complete: false, next_page: 2 }])
    expect(states.at(-1)?.retry_after).toEqual(resetAt)
  })

  test('a history cut by the rate limit is finished over several passes, then only new workouts are listed', async () => {
    const all = workouts(100, 100)
    const page = (n: number) => all.slice((n - 1) * WAHOO_PAGE_SIZE, n * WAHOO_PAGE_SIZE)
    const rows = new Map<number, WahooWorkoutRecord>()
    let history: WahooHistory = { complete: false, next_page: 1 }
    const run = async (budget: number) => {
      let calls = 0
      const pass = setup({ history, rows })
      vi.mocked(pass.deps.client.listWorkouts).mockImplementation(async (_t, n) => {
        calls++
        return {
          body: { page: n, per_page: WAHOO_PAGE_SIZE, total: all.length, workouts: page(n) },
          rateLimit: { remaining: budget - calls, resetAt: new Date(NOW.getTime() + 60_000) },
        }
      })
      vi.mocked(pass.deps.client.getWorkout).mockImplementation(async (_t, id) => {
        calls++
        return {
          body: { id, workout_summary: { file: { url: `https://cdn.example/${id}.fit` } } },
          rateLimit: { remaining: budget - calls, resetAt: new Date(NOW.getTime() + 60_000) },
        }
      })
      vi.mocked(pass.deps.setWorkoutOutcome).mockImplementation(async (_u, id, outcome) => {
        rows.set(id, record(outcome))
      })
      vi.mocked(pass.deps.setHistory).mockImplementation(async (_u, h) => {
        history = h
      })
      const result = await syncWahooWorkouts('alice', pass.deps)
      return { listed: vi.mocked(pass.deps.client.listWorkouts).mock.calls.map(([, n]) => n), result }
    }

    const first = await run(45)
    expect(first.result.status).toBe('rate_limited')
    expect(history).toEqual({ complete: false, next_page: 2 })

    const second = await run(45)
    expect(second.listed).toEqual([1, 2, 3])
    expect(history).toEqual({ complete: false, next_page: 3 })

    let passes = 0
    while (!history.complete && passes++ < 10) await run(45)
    expect(history.complete).toBe(true)
    expect(rows.size).toBe(100)
    expect([...rows.values()].every((r) => r.outcome === 'imported')).toBe(true)

    const quiet = await run(45)
    expect(quiet.listed).toEqual([1])
    expect(quiet.result).toMatchObject({ status: 'success', workouts_found: 0 })
  })

  test('a rate-limit stop past page 1 of a complete history makes the next pass go on from there', async () => {
    const resetAt = new Date(NOW.getTime() + 60_000)
    const { deps, histories } = setup({
      history: { complete: true, next_page: 20 },
      pages: [workouts(200, WAHOO_PAGE_SIZE), apiError(429, { remaining: 0, resetAt })],
    })
    await syncWahooWorkouts('alice', deps)
    expect(histories).toEqual([{ complete: false, next_page: 2 }])
  })

  test('a failure past page 1 of a complete history makes the next pass go on from that page', async () => {
    const all = workouts(200, WAHOO_PAGE_SIZE * 2 + 5)
    const pageOf = (n: number) => all.slice((n - 1) * WAHOO_PAGE_SIZE, n * WAHOO_PAGE_SIZE)
    const failing = setup({
      history: { complete: true, next_page: 20 },
      pages: [pageOf(1), pageOf(2), apiError(500)],
    })
    expect(await syncWahooWorkouts('alice', failing.deps)).toMatchObject({
      error: 'Wahoo API 500',
      status: 'error',
    })
    expect(failing.histories).toEqual([{ complete: false, next_page: 3 }])

    const next = setup({
      history: failing.histories[0],
      pages: [pageOf(1), pageOf(3)],
      rows: new Map([...pageOf(1), ...pageOf(2)].map((w) => [w.id, record('imported')])),
    })
    expect(await syncWahooWorkouts('alice', next.deps)).toMatchObject({
      status: 'success',
      workouts_imported: 5,
    })
    expect(next.order.filter((step) => step.startsWith('list'))).toEqual(['list 1', 'list 3'])
    expect(next.histories.at(-1)).toEqual({ complete: true, next_page: 4 })
  })

  test('a failure on page 1 stores no page', async () => {
    const { deps, histories } = setup({ history: { complete: true, next_page: 20 }, pages: [apiError(500)] })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('error')
    expect(histories).toEqual([])
  })

  test('a page that cannot be stored does not hide the failure of the pass', async () => {
    const { deps } = setup({ pages: [workouts(200, WAHOO_PAGE_SIZE), apiError(500)] })
    vi.mocked(deps.setHistory).mockRejectedValue(new Error('db down'))
    expect((await syncWahooWorkouts('alice', deps)).error).toBe('Wahoo API 500')
  })

  test('a rate-limit stop on page 1 stores no page: its unsettled workouts stay first in the list', async () => {
    const resetAt = new Date(NOW.getTime() + 240_000)
    const { deps, histories } = setup({
      detail: (id) => ({
        body: { id, workout_summary: { file: { url: `https://cdn.example/${id}.fit` } } },
        rateLimit: { remaining: 2, resetAt },
      }),
      history: { complete: true, next_page: 5 },
      pages: [[{ id: 3 }, { id: 2 }, { id: 1 }]],
    })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('rate_limited')
    expect(histories).toEqual([])
  })

  test('a list that never ends stops at the page ceiling, and the next pass goes on from there', async () => {
    const settled = workouts(100, WAHOO_PAGE_SIZE)
    const { deps, histories, states } = setup({
      rows: new Map(settled.map((w) => [w.id, record('imported')])),
    })
    vi.mocked(deps.client.listWorkouts).mockImplementation(async (_t, page) => ({
      body: { page, workouts: settled },
      rateLimit: plenty,
    }))
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('success')
    expect(deps.client.listWorkouts).toHaveBeenCalledTimes(WAHOO_MAX_PAGES_PER_PASS)
    expect(histories.at(-1)).toEqual({ complete: false, next_page: WAHOO_MAX_PAGES_PER_PASS + 1 })
    expect(states.at(-1)?.status).toBe('idle')
  })

  test('fills in a missing Wahoo user mapping with one user call', async () => {
    const { deps, order } = setup({ mappedWahooUserId: null, pages: [[]] })
    await syncWahooWorkouts('alice', deps)
    expect(order[0]).toBe('user')
    expect(deps.saveWahooUserMapping).toHaveBeenCalledWith('60462', 'alice')

    const mapped = setup({ pages: [[]] })
    await syncWahooWorkouts('alice', mapped.deps)
    expect(mapped.deps.client.getUser).not.toHaveBeenCalled()
  })

  test('leaves a Wahoo user that another user holds with them, without a warning', async () => {
    const { deps } = setup({ mappedWahooUserId: null, pages: [[{ id: 1 }]] })
    vi.mocked(deps.getUsernameByWahooUserId).mockResolvedValue('bob')
    expect(await syncWahooWorkouts('alice', deps)).toMatchObject({ status: 'success', workouts_imported: 1 })
    expect(deps.getUsernameByWahooUserId).toHaveBeenCalledWith('60462')
    expect(deps.saveWahooUserMapping).not.toHaveBeenCalled()
    expect(deps.auditWarn).not.toHaveBeenCalled()
  })

  test('a user lookup that fails is warned about and the pass goes on', async () => {
    const { deps } = setup({
      getUser: async () => {
        throw apiError(500)
      },
      mappedWahooUserId: null,
      pages: [[{ id: 1 }]],
    })
    expect(await syncWahooWorkouts('alice', deps)).toMatchObject({ status: 'success', workouts_imported: 1 })
    expect(deps.saveWahooUserMapping).not.toHaveBeenCalled()
    expect(deps.auditWarn).toHaveBeenCalled()
  })

  test('a stored hold that has not passed skips the pass without touching the state', async () => {
    const retry_after = new Date(NOW.getTime() + 60_000)
    const { deps, states } = setup({
      state: { data_type: 'workouts', provider: 'wahoo', retry_after, status: 'rate_limited' },
    })
    expect(await syncWahooWorkouts('alice', deps)).toMatchObject({ retry_after, status: 'skipped' })
    expect(deps.client.listWorkouts).not.toHaveBeenCalled()
    expect(states).toEqual([])
  })

  test('a passed hold lets the pass run', async () => {
    const { deps } = setup({
      state: {
        data_type: 'workouts',
        provider: 'wahoo',
        retry_after: new Date(NOW.getTime() - 1),
        status: 'idle',
      },
    })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('success')
  })

  test('a refused token is an error the pass reports', async () => {
    const { deps, states } = setup()
    vi.mocked(deps.client.getAccessToken).mockRejectedValue(
      Object.assign(new Error('Wahoo API 400 — invalid_grant'), {
        name: 'WahooApiError',
        rateLimit: {},
        status: 400,
        summary: 'invalid_grant',
      }),
    )
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toMatchObject({ error: 'Wahoo API 400 — invalid_grant', status: 'error' })
    expect(states.at(-1)).toEqual({
      data_type: 'workouts',
      error_message: 'Wahoo API 400 — invalid_grant',
      provider: 'wahoo',
      status: 'error',
    })
  })

  test('a run closed meanwhile ends the pass with an error and closes nothing twice', async () => {
    const { deps, imports } = setup({
      importFile: async () => ({ error: 'This import is no longer open', ok: false, runClosed: true }),
      pages: [[{ id: 1 }]],
    })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('error')
    expect(deps.setWorkoutOutcome).not.toHaveBeenCalled()
    expect(imports.complete).toHaveBeenCalledTimes(1)
  })

  test('a duplicate counts as imported', async () => {
    const { deps } = setup({
      importFile: async () => ({ ok: true, outcome: 'duplicate' }),
      pages: [[{ id: 1 }]],
    })
    expect(await syncWahooWorkouts('alice', deps)).toMatchObject({ workouts_imported: 1 })
    expect(deps.setWorkoutOutcome).toHaveBeenCalledWith('alice', 1, 'imported')
  })
})

describe('importWahooWebhookWorkout', () => {
  const webhookSetup = (rows = new Map<number, WahooWorkoutRecord>()) => {
    const { deps, imports, order } = setup({ rows })
    return { deps, imports, order }
  }

  const CDN = 'https://cdn.wahooligan.com/7.fit'

  test('imports the file in a run of its own and settles the workout', async () => {
    const { deps, imports, order } = webhookSetup()
    expect(await importWahooWebhookWorkout('alice', { fileUrl: CDN, id: 7 }, deps)).toBe('imported')
    expect(order).toEqual(['start', 'import wahoo/7.fit', 'settle 7 imported', 'complete'])
    expect(imports.start).toHaveBeenCalledWith('alice', 'wahoo_webhook')
    expect(deps.client.getWorkout).not.toHaveBeenCalled()
  })

  test('names the file as a pass does when the event carries the name', async () => {
    const { deps, order } = webhookSetup()
    await importWahooWebhookWorkout('alice', { fileUrl: CDN, id: 7, name: 'Morning ride' }, deps)
    expect(order).toContain('import wahoo/7 Morning ride.fit')
  })

  test('a link off the Wahoo CDN is not fetched; the workout is left for the pass', async () => {
    const { deps, imports, order } = webhookSetup()
    expect(
      await importWahooWebhookWorkout('alice', { fileUrl: 'https://169.254.169.254/latest', id: 7 }, deps),
    ).toBe('no_file')
    expect(deps.client.downloadFile).not.toHaveBeenCalled()
    expect(imports.start).not.toHaveBeenCalled()
    expect(order).toEqual(['settle 7 no_file'])
    expect(deps.auditWarn).toHaveBeenCalledWith('alice', 'sync', expect.any(String), {
      host: '169.254.169.254',
      workout_id: 7,
    })
  })

  test('a redirect from the link is refused: no run is opened and the workout is left for the pass', async () => {
    const { deps, imports, order } = webhookSetup()
    vi.mocked(deps.client.downloadFile).mockRejectedValue(
      Object.assign(new Error("Wahoo's file server answered 302"), { name: 'WahooRedirectRefusedError' }),
    )
    expect(await importWahooWebhookWorkout('alice', { fileUrl: CDN, id: 7 }, deps)).toBe('no_file')
    expect(deps.client.downloadFile).toHaveBeenCalledWith(CDN, expect.any(Number), { followRedirects: false })
    expect(imports.start).not.toHaveBeenCalled()
    expect(order).toEqual(['settle 7 no_file'])
    expect(deps.auditWarn).toHaveBeenCalledWith('alice', 'sync', expect.stringContaining('redirect'), {
      host: 'cdn.wahooligan.com',
      workout_id: 7,
    })
  })

  test('skips a workout already imported', async () => {
    const { deps, order } = webhookSetup(new Map([[7, record('imported')]]))
    expect(await importWahooWebhookWorkout('alice', { fileUrl: CDN, id: 7 }, deps)).toBe('already_imported')
    expect(order).toEqual([])
  })

  test('a workout without a file is settled no_file for the scheduled pass', async () => {
    const { deps, imports, order } = webhookSetup()
    expect(await importWahooWebhookWorkout('alice', { fileUrl: null, id: 7 }, deps)).toBe('no_file')
    expect(order).toEqual(['settle 7 no_file'])
    expect(imports.start).not.toHaveBeenCalled()
  })

  test('a failed download is recorded and settled failed', async () => {
    const { deps, order } = webhookSetup(new Map([[7, record('failed', { attempts: 1 })]]))
    vi.mocked(deps.client.downloadFile).mockRejectedValue(new Error('CDN 404'))
    expect(await importWahooWebhookWorkout('alice', { fileUrl: CDN, id: 7 }, deps)).toBe('failed')
    expect(order).toEqual(['start', 'failed wahoo:7', 'settle 7 failed', 'complete'])
  })
})
