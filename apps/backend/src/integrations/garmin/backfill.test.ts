import type { AxiosInstance } from 'axios'

import { AxiosError, AxiosHeaders } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import type { OAuthToken, SyncState } from '../../db/types.ts'

import {
  garminBackfillEndMessage,
  garminBackfillEndReason,
  garminBackfillTypes,
  garminHistoryOutcome,
} from './backfill-status.ts'
import { garminBackfill, garminBackfillUrl, garminErrorDetail } from './backfill.ts'
import { GarminOAuthNotConnectedError, GarminOAuthRefusedError } from './oauth-client.ts'
import { GARMIN_BACKFILL_PROVIDER, GARMIN_OAUTH_PROVIDER } from './oauth-status.ts'

const NOW = new Date('2026-12-08T10:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const MINUTE = 60 * 1000
const ACCESS = 'fake-access-token'
const P = GARMIN_BACKFILL_PROVIDER

const daysBefore = (date: Date, days: number) => new Date(date.getTime() - days * DAY)
const seconds = (date: Date) => String(Math.floor(date.getTime() / 1000))
/** `sync_start_date` is a DATE column: Postgres keeps only the day. */
const utcMidnight = (date: Date) => new Date(date.toISOString().slice(0, 10))

const grant = (scopes: string[] = []): OAuthToken => ({
  access_token: ACCESS,
  expires_at: new Date('2026-12-09T10:00:00Z'),
  provider: GARMIN_OAUTH_PROVIDER,
  refresh_token: 'fake-refresh',
  scopes,
})

const axiosFailure = (status: number, data?: unknown, headers: Record<string, string> = {}) => {
  const error = new AxiosError('request failed')
  error.response = { config: { headers: new AxiosHeaders() }, data, headers, status, statusText: 'x' }
  return error
}

const networkFailure = () => {
  const error = new AxiosError('socket hang up', 'ECONNRESET')
  return error
}

type Answer = (url: string) => unknown

const accepted: Answer = () => ({ data: '', status: 202 })

const typeOf = (url: string) => new URL(url).pathname.split('/').pop()!

const makeStore = (initial: SyncState[] = []) => {
  const rows = new Map<string, SyncState>(
    initial.map((row) => [`${row.provider}/${row.data_type}`, { ...row }]),
  )
  return {
    getAllSyncStates: vi.fn(async (_user: string, provider: string) =>
      [...rows.values()].filter((row) => row.provider === provider).map((row) => ({ ...row })),
    ),
    row: (dataType: string) => rows.get(`${P}/${dataType}`),
    rows,
    setSyncHistory: vi.fn(
      async (
        _user: string,
        provider: string,
        dataType: string,
        history: { version: number | null; cursor: Date | null },
      ) => {
        const row = rows.get(`${provider}/${dataType}`)
        if (!row) return
        row.history_version = history.version ?? undefined
        row.history_cursor = history.cursor ?? undefined
      },
    ),
    upsertSyncState: vi.fn(async (_user: string, state: SyncState) => {
      const key = `${state.provider}/${state.data_type}`
      const existing = rows.get(key)
      rows.set(key, {
        ...existing,
        data_type: state.data_type,
        error_message: state.error_message,
        last_sync_time: state.last_sync_time ?? existing?.last_sync_time,
        provider: state.provider,
        retry_after: state.retry_after,
        status: state.status,
        sync_start_date: state.sync_start_date
          ? utcMidnight(state.sync_start_date)
          : existing?.sync_start_date,
      })
    }),
  }
}

const makeBackfill = (
  options: {
    token?: OAuthToken | null
    rows?: SyncState[]
    answer?: Answer
    earliest?: Date | null
    getAccessToken?: (user: string) => Promise<string>
  } = {},
) => {
  const clock = { now: NOW }
  const store = makeStore(options.rows)
  const answers = { current: options.answer ?? accepted }
  const tokens = { current: options.token === undefined ? grant() : options.token }
  const get = vi.fn(async (url: string, _config?: unknown) => {
    const result = answers.current(url)
    if (result instanceof Error) throw result
    return result
  })
  const auditInfo = vi.fn(async () => {})
  const auditWarn = vi.fn(async () => {})
  const raiseBestEffort = vi.fn(async () => {})
  const getEarliestRawRecordTime = vi.fn(async () => options.earliest ?? null)
  const wait = vi.fn(async () => {})
  const backfill = garminBackfill({
    auditInfo,
    auditWarn,
    getAccessToken: options.getAccessToken ?? (async () => ACCESS),
    getAllSyncStates: store.getAllSyncStates,
    getEarliestRawRecordTime,
    getOAuthToken: async () => tokens.current,
    http: { get } as unknown as Pick<AxiosInstance, 'get'>,
    now: () => clock.now,
    raiseBestEffort,
    setSyncHistory: store.setSyncHistory,
    upsertSyncState: store.upsertSyncState,
    wait,
  })
  const requested = () => get.mock.calls.map(([url]) => url)
  const advance = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms)
  }
  return {
    advance,
    answers,
    auditInfo,
    auditWarn,
    backfill,
    clock,
    get,
    getEarliestRawRecordTime,
    raiseBestEffort,
    requested,
    store,
    tokens,
    wait,
  }
}

/** Steps a minute apart, so the limiter never holds the walk back. */
const stepMany = async (setup: ReturnType<typeof makeBackfill>, times: number) => {
  for (let i = 0; i < times; i += 1) {
    await setup.backfill.step('alice')
    setup.advance(MINUTE)
  }
}

const finishedRow = (data_type: string, over: Partial<SyncState> = {}): SyncState => ({
  data_type,
  history_cursor: daysBefore(NOW, 5 * 365),
  history_version: 1,
  last_sync_time: NOW,
  provider: P,
  status: 'idle',
  ...over,
})

const control = (over: Partial<SyncState> = {}): SyncState => ({
  data_type: 'connection',
  provider: P,
  status: 'idle',
  sync_start_date: NOW,
  ...over,
})

const allTypes = garminBackfillTypes.map(({ type }) => type)

describe('garminBackfillUrl', () => {
  it('names the type and the window in whole seconds', () => {
    expect(
      garminBackfillUrl('dailies', new Date('2026-11-08T10:00:00.900Z'), new Date('2026-12-08T10:00:00Z')),
    ).toBe(
      'https://apis.garmin.com/wellness-api/rest/backfill/dailies?summaryStartTimeInSeconds=1794132000&summaryEndTimeInSeconds=1796724000',
    )
  })
})

describe('garminErrorDetail', () => {
  it('reads errorMessage, error and error_description, or text, at most 300 characters', () => {
    expect(garminErrorDetail({ errorMessage: 'Duplicate backfill' })).toBe('Duplicate backfill')
    expect(garminErrorDetail({ error: 'forbidden', error_description: 'no history' })).toBe(
      'forbidden: no history',
    )
    expect(garminErrorDetail('  plain text ')).toBe('plain text')
    expect(garminErrorDetail('x'.repeat(400))).toHaveLength(300)
    expect(garminErrorDetail(null)).toBe('')
    expect(garminErrorDetail({ other: 1 })).toBe('')
    const token = 'secret-token-value'
    expect(garminErrorDetail(`${'x'.repeat(295)}${token}`, [token])).toBe(`${'x'.repeat(295)}[REDA`)
  })
})

describe('step', () => {
  it('creates the control row and asks for the newest window of the first three types', async () => {
    const setup = makeBackfill()
    await setup.backfill.step('alice')

    expect(setup.store.row('connection')).toMatchObject({
      history_cursor: NOW,
      status: 'idle',
      sync_start_date: utcMidnight(NOW),
    })
    const start = daysBefore(NOW, 30)
    expect(setup.requested()).toEqual(
      ['dailies', 'epochs', 'sleeps'].map(
        (type) =>
          `https://apis.garmin.com/wellness-api/rest/backfill/${type}?summaryStartTimeInSeconds=${seconds(start)}&summaryEndTimeInSeconds=${seconds(NOW)}`,
      ),
    )
    expect(setup.get.mock.calls[0][1]).toEqual({ headers: { Authorization: `Bearer ${ACCESS}` } })
    expect(setup.wait).toHaveBeenCalledTimes(2)
    expect(setup.wait).toHaveBeenCalledWith(1000)
    expect(setup.store.row('dailies')).toMatchObject({
      history_cursor: start,
      last_sync_time: NOW,
      status: 'idle',
    })
    expect(setup.store.row('dailies')?.history_version).toBeUndefined()
    expect(setup.auditInfo).toHaveBeenCalledWith(
      'alice',
      'sync',
      'Garmin history: asking Garmin for the data from before the connection',
      { from: NOW.toISOString() },
    )
  })

  it('covers the newest month of every type before going further back, 30 days per answered window', async () => {
    const setup = makeBackfill()
    await stepMany(setup, 6)

    const windows = setup.requested().map((url) => {
      const params = new URL(url).searchParams
      return [typeOf(url), params.get('summaryEndTimeInSeconds')]
    })
    expect(windows.slice(0, 16).map(([type]) => type)).toEqual(allTypes)
    expect(new Set(windows.slice(0, 16).map(([, end]) => end))).toEqual(new Set([seconds(NOW)]))
    expect(windows[16]).toEqual(['dailies', seconds(daysBefore(NOW, 30))])
    expect(setup.store.row('dailies')?.history_cursor).toEqual(daysBefore(NOW, 60))
  })

  it('clamps the last window to five years and finishes the type there', async () => {
    const anchor = NOW
    const floor = daysBefore(anchor, 5 * 365)
    const cursor = new Date(floor.getTime() + 10 * DAY)
    const rows = [
      control(),
      ...allTypes.filter((type) => type !== 'dailies').map((type) => finishedRow(type)),
      {
        data_type: 'dailies',
        history_cursor: cursor,
        last_sync_time: NOW,
        provider: P,
        status: 'idle' as const,
      },
    ]
    const setup = makeBackfill({ rows })
    await setup.backfill.step('alice')

    expect(setup.requested()).toEqual([garminBackfillUrl('dailies', floor, cursor)])
    expect(setup.store.row('dailies')).toMatchObject({ history_cursor: floor, history_version: 1 })
    expect(setup.auditInfo).toHaveBeenCalledWith(
      'alice',
      'sync',
      'Garmin history: asked for all of dailies',
      {
        back_to: floor.toISOString(),
      },
    )

    setup.advance(MINUTE)
    await setup.backfill.step('alice')
    expect(setup.get).toHaveBeenCalledTimes(1)
  })

  it('counts a 409 as answered and audits it', async () => {
    const setup = makeBackfill({
      answer: (url) =>
        typeOf(url) === 'dailies' ? axiosFailure(409, { errorMessage: 'duplicate' }) : { status: 202 },
    })
    await setup.backfill.step('alice')

    expect(setup.store.row('dailies')).toMatchObject({ history_cursor: daysBefore(NOW, 30), status: 'idle' })
    expect(setup.auditInfo).toHaveBeenCalledWith(
      'alice',
      'sync',
      'Garmin history: dailies was already requested',
      expect.any(Object),
    )
  })

  it('finishes a type Garmin does not know (404) as unsupported, and goes on', async () => {
    const setup = makeBackfill({
      answer: (url) => (typeOf(url) === 'dailies' ? axiosFailure(404, 'Not Found') : { status: 202 }),
    })
    await setup.backfill.step('alice')

    const row = setup.store.row('dailies')!
    expect(row).toMatchObject({ history_version: 1, status: 'error' })
    expect(row.history_cursor).toBeUndefined()
    expect(garminBackfillEndReason(row)).toBe('unsupported')
    expect(row.error_message).toBe('unsupported: 404 Not Found')
    expect(setup.requested()).toHaveLength(3)
    expect(setup.auditWarn).toHaveBeenCalledWith(
      'alice',
      'sync',
      'Garmin history: stopped asking for dailies',
      {
        detail: 'Not Found',
        reason: 'unsupported',
        status: 404,
      },
    )
  })

  it.each([400, 403, 412])(
    'finishes a type Garmin refuses (%i) as refused, keeping the cursor',
    async (status) => {
      const cursor = daysBefore(NOW, 60)
      const setup = makeBackfill({
        answer: () => axiosFailure(status, { errorMessage: 'no historical data' }),
        rows: [
          control(),
          ...allTypes.filter((type) => type !== 'dailies').map((type) => finishedRow(type)),
          { data_type: 'dailies', history_cursor: cursor, last_sync_time: NOW, provider: P, status: 'idle' },
        ],
      })
      await setup.backfill.step('alice')

      expect(setup.requested().map(typeOf)).toEqual(['dailies'])
      const row = setup.store.row('dailies')!
      expect(row).toMatchObject({ history_cursor: cursor, history_version: 1, status: 'error' })
      expect(row.error_message).toBe(`refused: ${status} no historical data`)
      expect(garminBackfillEndReason(row)).toBe('refused')
    },
  )

  it('pauses the type and every user on a 429, and honours a longer Retry-After', async () => {
    const setup = makeBackfill({ answer: () => axiosFailure(429, undefined, { 'retry-after': '7200' }) })
    await setup.backfill.step('alice')

    expect(setup.requested()).toHaveLength(1)
    expect(setup.store.row('dailies')).toMatchObject({
      retry_after: new Date(NOW.getTime() + 2 * 60 * MINUTE),
      status: 'error',
    })

    setup.answers.current = accepted
    setup.advance(60 * MINUTE)
    await setup.backfill.step('alice')
    await setup.backfill.step('bob')
    expect(setup.requested()).toHaveLength(1)

    setup.advance(61 * MINUTE)
    await setup.backfill.step('alice')
    expect(setup.requested()).toHaveLength(4)
  })

  it('pauses an hour on a 429 without Retry-After, at most a day with one', async () => {
    const setup = makeBackfill({ answer: () => axiosFailure(429, undefined, { 'retry-after': '999999' }) })
    await setup.backfill.step('alice')
    expect(setup.store.row('dailies')?.retry_after).toEqual(new Date(NOW.getTime() + DAY))

    const plain = makeBackfill({ answer: () => axiosFailure(429) })
    await plain.backfill.step('alice')
    expect(plain.store.row('dailies')?.retry_after).toEqual(new Date(NOW.getTime() + 60 * MINUTE))
  })

  it.each([
    ['a 500', () => axiosFailure(500, 'oops')],
    ['a 401', () => axiosFailure(401)],
    ['no answer', () => networkFailure()],
  ])('pauses the type an hour on %s and stops the call', async (_name, failure) => {
    const setup = makeBackfill({ answer: failure })
    await setup.backfill.step('alice')

    expect(setup.requested()).toHaveLength(1)
    const row = setup.store.row('dailies')!
    expect(row).toMatchObject({ retry_after: new Date(NOW.getTime() + 60 * MINUTE), status: 'error' })
    expect(row.history_version).toBeUndefined()

    setup.answers.current = accepted
    setup.advance(MINUTE)
    await setup.backfill.step('alice')
    expect(setup.requested().slice(1).map(typeOf)).toEqual(['epochs', 'sleeps', 'bodyComps'])

    setup.advance(60 * MINUTE)
    await setup.backfill.step('alice')
    expect(setup.requested().slice(4).map(typeOf)).toContain('dailies')
  })

  it('pauses on a failure to get the access token, and stops quietly when the grant is gone', async () => {
    const failing = makeBackfill({
      getAccessToken: async () => {
        throw new Error('Garmin token request 500')
      },
    })
    await failing.backfill.step('alice')
    expect(failing.get).not.toHaveBeenCalled()
    expect(failing.store.row('dailies')).toMatchObject({ status: 'error' })

    for (const error of [new GarminOAuthNotConnectedError(), new GarminOAuthRefusedError()]) {
      const gone = makeBackfill({
        getAccessToken: async () => {
          throw error
        },
      })
      await gone.backfill.step('alice')
      expect(gone.get).not.toHaveBeenCalled()
      expect(gone.store.row('dailies')).toBeUndefined()
      expect(gone.auditWarn).not.toHaveBeenCalled()
    }
  })

  it('gives a type up after fourteen days without an answer', async () => {
    const anchor = daysBefore(NOW, 15)
    const setup = makeBackfill({
      answer: () => axiosFailure(503),
      rows: [control({ sync_start_date: anchor })],
    })
    await setup.backfill.step('alice')

    const row = setup.store.row('dailies')!
    expect(row).toMatchObject({ history_version: 1, status: 'error' })
    expect(garminBackfillEndReason(row)).toBe('gave up')
  })

  it('never asks for a finished type again', async () => {
    const setup = makeBackfill({ rows: [control(), ...allTypes.map((type) => finishedRow(type))] })
    await stepMany(setup, 3)
    expect(setup.get).not.toHaveBeenCalled()
  })

  it('sends no more than three requests a minute across users', async () => {
    const setup = makeBackfill()
    await setup.backfill.step('alice')
    await setup.backfill.step('bob')
    expect(setup.requested()).toHaveLength(3)

    setup.advance(MINUTE)
    await setup.backfill.step('bob')
    expect(setup.requested()).toHaveLength(6)
  })

  it('keeps the time of day of the connection for a type first asked in a later step', async () => {
    const setup = makeBackfill()
    await setup.backfill.step('alice')
    setup.advance(61 * 1000)
    await setup.backfill.step('alice')

    const ends = setup
      .requested()
      .map((url) => [typeOf(url), new URL(url).searchParams.get('summaryEndTimeInSeconds')])
    expect(ends.slice(3)).toEqual(
      ['bodyComps', 'stressDetails', 'userMetrics'].map((type) => [type, seconds(NOW)]),
    )
    expect(setup.store.row('connection')?.sync_start_date).toEqual(utcMidnight(NOW))
  })

  it('anchors a walk started before the time was kept at its stored day', async () => {
    const midnight = utcMidnight(NOW)
    const setup = makeBackfill({ rows: [control({ sync_start_date: midnight })] })
    await setup.backfill.step('alice')

    expect(setup.requested()[0]).toBe(garminBackfillUrl('dailies', daysBefore(midnight, 30), midnight))
    expect(setup.store.row('connection')?.history_cursor).toBeUndefined()
  })
})

describe('taking turns', () => {
  const TICK = 5 * MINUTE
  const senders = (setup: ReturnType<typeof makeBackfill>) =>
    setup.get.mock.calls.map(([, config]) =>
      String((config as { headers: { Authorization: string } }).headers.Authorization).replace(
        'Bearer fake-access-',
        '',
      ),
    )
  const makeUsers = () => makeBackfill({ getAccessToken: async (user) => `fake-access-${user}` })

  it('gives each walking user the requests of a tick in turn', async () => {
    const setup = makeUsers()
    for (let tick = 0; tick < 6; tick += 1) {
      for (const user of ['a', 'b', 'c']) await setup.backfill.step(user)
      setup.advance(TICK)
    }
    expect(senders(setup)).toEqual(['a', 'b', 'c', 'a', 'b', 'c'].flatMap((user) => [user, user, user]))
  })

  it('does not let a user who stopped stepping hold the others back', async () => {
    const setup = makeUsers()
    await setup.backfill.step('a')
    await setup.backfill.step('b')
    setup.advance(TICK)
    for (let tick = 0; tick < 5; tick += 1) {
      for (const user of ['a', 'c']) await setup.backfill.step(user)
      setup.advance(TICK)
    }
    const after = senders(setup).slice(3)
    expect(after).toContain('a')
    expect(after).toContain('c')
    expect(after).not.toContain('b')
  })

  it('does not keep a user whose token cannot be had first in line', async () => {
    const setup = makeBackfill({
      getAccessToken: async (user) => {
        if (user === 'b') throw new Error('token endpoint down')
        return `fake-access-${user}`
      },
    })
    for (let tick = 0; tick < 4; tick += 1) {
      for (const user of ['a', 'b', 'c']) await setup.backfill.step(user)
      setup.advance(TICK)
    }
    expect(senders(setup)).toEqual(['a', 'c', 'a', 'c'].flatMap((user) => [user, user, user]))
  })

  it('leaves a user walking alone three requests every tick', async () => {
    const setup = makeUsers()
    for (let tick = 0; tick < 3; tick += 1) {
      await setup.backfill.step('a')
      setup.advance(TICK)
    }
    expect(senders(setup)).toEqual(Array(9).fill('a'))
  })

  it('asks for nothing and raises not_shared once when the permissions lack historical data', async () => {
    const setup = makeBackfill({ token: grant(['HEALTH_EXPORT', 'ACTIVITY_EXPORT']) })
    await stepMany(setup, 2)

    expect(setup.get).not.toHaveBeenCalled()
    expect(setup.raiseBestEffort).toHaveBeenCalledTimes(1)
    expect(setup.raiseBestEffort).toHaveBeenCalledWith('alice', {
      body: 'Sharing historical data was off when you connected. To get your earlier data, disconnect and connect with Garmin again with that option on, or import your Garmin data export.',
      data: { outcome: 'not_shared', requested_back_to: null },
      dedupe_key: `garmin_history:${NOW.toISOString()}:not_shared`,
      link: '/data-sources/garmin',
      title: 'Garmin is not sharing your history',
      type: 'garmin_history',
    })
    expect(setup.store.row('connection')?.error_message).toBe('not_shared')
  })

  it('asks only for the types whose permission was shared', async () => {
    const setup = makeBackfill({ token: grant(['ACTIVITY_EXPORT', 'HISTORICAL_DATA_EXPORT']) })
    await stepMany(setup, 2)
    expect(new Set(setup.requested().map(typeOf))).toEqual(
      new Set(['activities', 'activityDetails', 'moveiq']),
    )
    expect(setup.store.row('dailies')).toBeUndefined()
  })

  it('does nothing without a grant or with a refused one', async () => {
    for (const token of [null, { ...grant(), access_token: '' }, { ...grant(), refused_at: NOW }]) {
      const setup = makeBackfill({ token })
      await setup.backfill.step('alice')
      expect(setup.get).not.toHaveBeenCalled()
      expect(setup.store.upsertSyncState).not.toHaveBeenCalled()
      expect(setup.raiseBestEffort).not.toHaveBeenCalled()
    }
  })

  it('never throws: a failing database read is audited and swallowed', async () => {
    const setup = makeBackfill()
    setup.store.getAllSyncStates.mockRejectedValueOnce(new Error('db down'))
    await expect(setup.backfill.step('alice')).resolves.toBeUndefined()
    expect(setup.auditWarn).toHaveBeenCalledWith('alice', 'sync', 'Garmin history: the step failed', {
      error: 'db down',
    })
  })

  it('keeps the access token out of every audited and stored message', async () => {
    const leak = `bad token ${ACCESS}`
    const setup = makeBackfill({
      answer: (url) => {
        const type = typeOf(url)
        if (type === 'dailies') return axiosFailure(403, { errorMessage: leak })
        if (type === 'epochs') return axiosFailure(404, leak)
        return axiosFailure(500, { error: leak })
      },
    })
    await setup.backfill.step('alice')
    const said = JSON.stringify([
      setup.auditWarn.mock.calls,
      setup.auditInfo.mock.calls,
      [...setup.store.rows.values()],
    ])
    expect(said).toContain('[REDACTED]')
    expect(said).not.toContain(ACCESS)
  })
})

describe('notification', () => {
  const settledRows = (over: (type: string) => Partial<SyncState> = () => ({}), anchor = NOW) => [
    control({ sync_start_date: anchor }),
    ...allTypes.map((type) => finishedRow(type, { last_sync_time: anchor, ...over(type) })),
  ]

  it('raises unavailable when Garmin accepted nothing', async () => {
    const setup = makeBackfill({
      rows: settledRows(() => ({
        error_message: garminBackfillEndMessage('refused', 403, 'forbidden'),
        history_cursor: undefined,
        status: 'error',
      })),
    })
    await stepMany(setup, 2)

    expect(setup.raiseBestEffort).toHaveBeenCalledTimes(1)
    expect(setup.raiseBestEffort).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({
        data: { outcome: 'unavailable', requested_back_to: null },
        link: '/data-sources/import/garmin',
        title: 'Garmin did not send your history',
      }),
    )
  })

  it('raises partial only after the settle time, and only when older data arrived', async () => {
    const anchor = NOW
    const cursor = daysBefore(anchor, 90)
    const setup = makeBackfill({
      earliest: daysBefore(anchor, 80),
      rows: settledRows(
        (type) =>
          type === 'dailies'
            ? {
                error_message: garminBackfillEndMessage('refused', 400, ''),
                history_cursor: cursor,
                status: 'error',
              }
            : {},
        anchor,
      ),
    })
    await setup.backfill.step('alice')
    expect(setup.raiseBestEffort).not.toHaveBeenCalled()

    setup.advance(DAY)
    await setup.backfill.step('alice')
    setup.advance(MINUTE)
    await setup.backfill.step('alice')
    expect(setup.getEarliestRawRecordTime).toHaveBeenCalledWith('alice', 'garmin')
    expect(setup.raiseBestEffort).toHaveBeenCalledTimes(1)
    expect(setup.raiseBestEffort).toHaveBeenCalledWith('alice', {
      body: 'Garmin accepted requests back to 2021-12-09, and not for every kind of data. Import your Garmin data export for the rest.',
      data: { outcome: 'partial', requested_back_to: daysBefore(anchor, 5 * 365).toISOString() },
      dedupe_key: `garmin_history:${anchor.toISOString()}:partial`,
      link: '/data-sources/import/garmin',
      title: 'Garmin sent only part of your history',
      type: 'garmin_history',
    })
  })

  it('does not look for older data when Garmin ended every walk within the first weeks', async () => {
    const setup = makeBackfill({
      earliest: null,
      rows: settledRows(() => ({
        error_message: garminBackfillEndMessage('refused', 400, ''),
        history_cursor: daysBefore(NOW, 30),
        status: 'error',
      })),
    })
    setup.advance(DAY)
    await stepMany(setup, 2)

    expect(setup.getEarliestRawRecordTime).not.toHaveBeenCalled()
    expect(setup.raiseBestEffort).toHaveBeenCalledTimes(1)
    expect(setup.raiseBestEffort).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ data: expect.objectContaining({ outcome: 'partial' }) }),
    )
  })

  it('records complete without a notification when older data arrived', async () => {
    const setup = makeBackfill({ earliest: daysBefore(NOW, 400), rows: settledRows() })
    setup.advance(DAY)
    await setup.backfill.step('alice')

    expect(setup.raiseBestEffort).not.toHaveBeenCalled()
    expect(setup.store.row('connection')?.error_message).toBe('complete')
    setup.advance(MINUTE)
    await setup.backfill.step('alice')
    expect(setup.getEarliestRawRecordTime).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['nothing at all', null, 'you connected'],
    ['only recent data', daysBefore(NOW, 20), '2026-11-18'],
  ])('raises nothing_arrived when %s has arrived, once', async (_name, earliest, before) => {
    const setup = makeBackfill({ earliest, rows: settledRows() })
    setup.advance(DAY)
    await stepMany(setup, 2)

    expect(setup.raiseBestEffort).toHaveBeenCalledTimes(1)
    expect(setup.raiseBestEffort).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({
        body: `Garmin accepted the requests, but nothing from before ${before} has arrived. If you have older Garmin data, import your Garmin data export.`,
        data: { outcome: 'nothing_arrived', requested_back_to: daysBefore(NOW, 5 * 365).toISOString() },
        title: 'No Garmin history has arrived',
      }),
    )
    expect(setup.store.row('connection')?.error_message).toBe('nothing_arrived')
    expect(setup.getEarliestRawRecordTime).toHaveBeenCalledTimes(1)
  })

  it('raises nothing while requests are still going', async () => {
    const setup = makeBackfill()
    await stepMany(setup, 3)
    expect(setup.raiseBestEffort).not.toHaveBeenCalled()
  })
})

describe('garminHistoryOutcome', () => {
  const rows = (over: (type: string) => Partial<SyncState> = () => ({}), extra: Partial<SyncState> = {}) => [
    control(extra),
    ...allTypes.map((type) => finishedRow(type, over(type))),
  ]
  const back = daysBefore(NOW, 5 * 365).toISOString()

  it('is not_started without a control row', () => {
    expect(garminHistoryOutcome(grant(), [])).toEqual({ requested_back_to: null, status: 'not_started' })
  })

  it('is not_shared when the known permissions lack historical data', () => {
    expect(garminHistoryOutcome(grant(['HEALTH_EXPORT']), [control()]).status).toBe('not_shared')
    expect(garminHistoryOutcome(grant([]), [control()]).status).toBe('requesting')
  })

  it('is requesting while a permitted type is unfinished or has no row', () => {
    const cursor = daysBefore(NOW, 30)
    expect(
      garminHistoryOutcome(grant(), [
        control(),
        { data_type: 'dailies', history_cursor: cursor, provider: P, status: 'idle' },
      ]),
    ).toEqual({ requested_back_to: cursor.toISOString(), status: 'requesting' })
    const allButMct = rows().filter((row) => row.data_type !== 'mct')
    expect(garminHistoryOutcome(grant(), allButMct).status).toBe('requesting')
    expect(
      garminHistoryOutcome(grant(['HEALTH_EXPORT', 'ACTIVITY_EXPORT', 'HISTORICAL_DATA_EXPORT']), allButMct)
        .status,
    ).toBe('complete')
  })

  it('is complete when every type reached the cap, ignoring unsupported ones', () => {
    expect(garminHistoryOutcome(grant(), rows())).toEqual({ requested_back_to: back, status: 'complete' })
    const unsupported = rows((type) =>
      type === 'mct'
        ? { error_message: garminBackfillEndMessage('unsupported', 404, ''), history_cursor: undefined }
        : {},
    )
    expect(garminHistoryOutcome(grant(), unsupported).status).toBe('complete')
  })

  it('is partial when a type ended early and another was answered', () => {
    for (const reason of ['refused', 'gave up'] as const) {
      const partial = rows((type) =>
        type === 'hrv'
          ? { error_message: garminBackfillEndMessage(reason, 403, ''), history_cursor: undefined }
          : {},
      )
      expect(garminHistoryOutcome(grant(), partial).status).toBe('partial')
    }
  })

  it('is unavailable when no type was answered, unsupported ones included', () => {
    const none = rows((type) => ({
      error_message: garminBackfillEndMessage(type === 'mct' ? 'unsupported' : 'refused', 403, ''),
      history_cursor: undefined,
    }))
    expect(garminHistoryOutcome(grant(), none)).toEqual({ requested_back_to: null, status: 'unavailable' })
  })

  it('ignores the control row’s cursor, which holds the walk’s anchor', () => {
    const cursor = daysBefore(NOW, 30)
    expect(
      garminHistoryOutcome(grant(), [
        control({ history_cursor: daysBefore(NOW, 10 * 365) }),
        { data_type: 'dailies', history_cursor: cursor, provider: P, status: 'idle' },
      ]),
    ).toEqual({ requested_back_to: cursor.toISOString(), status: 'requesting' })
    expect(
      garminHistoryOutcome(grant(), rows(undefined, { history_cursor: daysBefore(NOW, 10 * 365) })),
    ).toEqual({ requested_back_to: back, status: 'complete' })
  })

  it('keeps a recorded nothing_arrived once every type finished', () => {
    expect(garminHistoryOutcome(grant(), rows(undefined, { error_message: 'nothing_arrived' })).status).toBe(
      'nothing_arrived',
    )
  })
})
