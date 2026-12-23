import type { Request, Response } from 'express'

import axios from 'axios'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import {
  deleteOAuthToken,
  getOAuthToken,
  initializeSchema,
  markOAuthTokenRefused,
  schemaInitialized,
  upsertOAuthToken,
} from '../../db/index.ts'
import {
  SIGNED_STATE_MAX_AGE_MS,
  signOAuthState,
  verifyOAuthState,
} from '../../services/signed-oauth-state.ts'
import { heartRateWindows, ouraClient } from './client.ts'

vi.mock('axios')
vi.mock('../../db/index.ts', () => ({
  deleteOAuthToken: vi.fn(),
  getOAuthToken: vi.fn(),
  initializeSchema: vi.fn(),
  markOAuthTokenRefused: vi.fn(),
  schemaInitialized: vi.fn(),
  upsertOAuthToken: vi.fn(),
}))

const mockedAxios = vi.mocked(axios)

const client = ouraClient(
  async () => ({ clientId: 'client-id', clientSecret: 'client-secret' }),
  'https://example.com/api',
)

describe('ouraClient.disconnect', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockedAxios.post = vi.fn().mockResolvedValue({ data: {} })
    vi.mocked(deleteOAuthToken).mockResolvedValue(true)
  })

  test('revokes the access token at Oura and deletes the stored grant', async () => {
    vi.mocked(getOAuthToken).mockResolvedValue({ access_token: 'live-token', provider: 'oura' })

    await client.disconnect('alice')

    expect(mockedAxios.post).toHaveBeenCalledWith('https://api.ouraring.com/oauth/revoke', undefined, {
      headers: { 'User-Agent': expect.stringMatching(/^Aurboda\//) },
      params: { access_token: 'live-token' },
    })
    expect(deleteOAuthToken).toHaveBeenCalledWith('alice', 'oura')
  })

  test('still deletes the stored grant when the revoke fails', async () => {
    vi.mocked(getOAuthToken).mockResolvedValue({ access_token: 'dead-token', provider: 'oura' })
    mockedAxios.post = vi
      .fn()
      .mockRejectedValue(new Error('403 from https://api.ouraring.com/oauth/revoke?access_token=dead-token'))

    await expect(client.disconnect('alice')).resolves.toBeUndefined()

    expect(deleteOAuthToken).toHaveBeenCalledWith('alice', 'oura')
    expect(console.warn).toHaveBeenCalledWith(
      expect.not.stringContaining('dead-token'),
      expect.not.stringContaining('dead-token'),
    )
  })

  test('does nothing when the user has no Oura grant', async () => {
    vi.mocked(getOAuthToken).mockResolvedValue(null)

    await expect(client.disconnect('alice')).resolves.toBeUndefined()

    expect(mockedAxios.post).not.toHaveBeenCalled()
    expect(deleteOAuthToken).not.toHaveBeenCalled()
  })
})

describe('ouraClient.getAccessToken', () => {
  const expired = {
    access_token: 'old',
    expires_at: new Date('2020-01-01T00:00:00Z'),
    provider: 'oura',
    refresh_token: 'refresh-1',
  }
  const rejection = (status: number, error: string) =>
    Object.assign(new Error(`Request failed with status code ${status}`), {
      response: { data: { error }, status },
    })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getOAuthToken).mockResolvedValue(expired)
  })

  test('marks the grant refused when Oura turns the refresh token down', async () => {
    const error = rejection(400, 'invalid_grant')
    mockedAxios.post = vi.fn().mockRejectedValue(error)

    await expect(client.getAccessToken('alice')).rejects.toBe(error)
    expect(markOAuthTokenRefused).toHaveBeenCalledWith('alice', 'oura', 'refresh-1')
  })

  test.each([
    [401, 'invalid_client'],
    [500, 'invalid_grant'],
  ])('does not mark the grant on a %i %s', async (status, code) => {
    mockedAxios.post = vi.fn().mockRejectedValue(rejection(status, code))

    await expect(client.getAccessToken('alice')).rejects.toThrow()
    expect(markOAuthTokenRefused).not.toHaveBeenCalled()
  })

  test('stores a fresh token without marking anything', async () => {
    mockedAxios.post = vi
      .fn()
      .mockResolvedValue({ data: { access_token: 'new', expires_in: 3600, refresh_token: 'refresh-2' } })

    expect(await client.getAccessToken('alice')).toBe('new')
    expect(markOAuthTokenRefused).not.toHaveBeenCalled()
    expect(upsertOAuthToken).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ refresh_token: 'refresh-2' }),
    )
  })

  const refreshed = (access_token: string) => ({
    data: { access_token, expires_in: 3600, refresh_token: 'refresh-2' },
  })

  test('concurrent callers for one user share one exchange', async () => {
    const exchange = Promise.withResolvers<ReturnType<typeof refreshed>>()
    mockedAxios.post = vi.fn().mockReturnValue(exchange.promise)

    const calls = Promise.all([1, 2, 3].map(() => client.getAccessToken('alice')))
    await vi.waitFor(() => expect(mockedAxios.post).toHaveBeenCalled())
    exchange.resolve(refreshed('new'))

    expect(await calls).toEqual(['new', 'new', 'new'])
    expect(mockedAxios.post).toHaveBeenCalledTimes(1)
    expect(upsertOAuthToken).toHaveBeenCalledTimes(1)
  })

  test('different users do not share a refresh', async () => {
    mockedAxios.post = vi
      .fn()
      .mockResolvedValueOnce(refreshed('for-alice'))
      .mockResolvedValueOnce(refreshed('for-bob'))

    expect(await Promise.all([client.getAccessToken('alice'), client.getAccessToken('bob')])).toEqual([
      'for-alice',
      'for-bob',
    ])
    expect(mockedAxios.post).toHaveBeenCalledTimes(2)
  })

  test('a call after a settled refresh, failed or not, makes its own exchange', async () => {
    mockedAxios.post = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(refreshed('second'))
      .mockResolvedValueOnce(refreshed('third'))

    await expect(client.getAccessToken('alice')).rejects.toThrow('timeout')
    expect(await client.getAccessToken('alice')).toBe('second')
    expect(await client.getAccessToken('alice')).toBe('third')
    expect(mockedAxios.post).toHaveBeenCalledTimes(3)
  })

  test('a refusal after another writer replaced the token returns the stored one', async () => {
    vi.mocked(getOAuthToken)
      .mockResolvedValueOnce(expired)
      .mockResolvedValueOnce({
        access_token: 'theirs',
        expires_at: new Date(Date.now() + 3_600_000),
        provider: 'oura',
        refresh_token: 'refresh-2',
      })
    mockedAxios.post = vi.fn().mockRejectedValue(rejection(400, 'invalid_grant'))

    expect(await client.getAccessToken('alice')).toBe('theirs')
    expect(markOAuthTokenRefused).not.toHaveBeenCalled()
  })

  test('a refusal when the replacing token has expired too rejects and marks the token that was sent', async () => {
    const error = rejection(400, 'invalid_grant')
    vi.mocked(getOAuthToken)
      .mockResolvedValueOnce(expired)
      .mockResolvedValueOnce({ ...expired, access_token: 'theirs', refresh_token: 'refresh-2' })
    mockedAxios.post = vi.fn().mockRejectedValue(error)

    await expect(client.getAccessToken('alice')).rejects.toBe(error)
    expect(getOAuthToken).toHaveBeenCalledTimes(2)
    expect(markOAuthTokenRefused).toHaveBeenCalledWith('alice', 'oura', 'refresh-1')
  })
})

describe('ouraClient.getTags', () => {
  const ouraTag = (overrides: {
    custom_name?: string | null
    id: string
    tag_type_code?: string | null
  }) => ({
    comment: null,
    custom_name: null,
    end_time: '2026-01-02T10:00:00+00:00',
    start_time: '2026-01-02T09:00:00+00:00',
    tag_type_code: null,
    ...overrides,
  })

  const getTags = async (tags: ReturnType<typeof ouraTag>[], mappings?: Record<string, string>) => {
    mockedAxios.get = vi.fn().mockResolvedValue({ data: { data: tags } })
    return client.getTags(
      new Date('2026-01-01T00:00:00Z'),
      new Date('2026-01-03T00:00:00Z'),
      'token',
      mappings,
    )
  }

  test('names the tag by mapping, custom name, code or unknown, and marks only a bare code', async () => {
    const tags = await getTags(
      [
        ouraTag({ id: 'mapped', tag_type_code: 'tag_generic_beer' }),
        ouraTag({ custom_name: 'Late dinner', id: 'custom', tag_type_code: 'tag_sleep_latemeal' }),
        ouraTag({ id: 'bare', tag_type_code: 'tag_sleep_sauna' }),
        ouraTag({ id: 'neither' }),
      ],
      { tag_generic_beer: 'Beer' },
    )

    const byId = Object.fromEntries(tags.map((tag) => [tag.external_id, tag]))
    expect(byId.mapped).toMatchObject({ tag: 'Beer', tag_key: 'tag_generic_beer' })
    expect(byId.mapped).not.toHaveProperty('tag_from_code')
    expect(byId.custom).toMatchObject({ tag: 'Late dinner', tag_key: 'tag_sleep_latemeal' })
    expect(byId.custom).not.toHaveProperty('tag_from_code')
    expect(byId.bare).toMatchObject({
      tag: 'tag_sleep_sauna',
      tag_from_code: true,
      tag_key: 'tag_sleep_sauna',
    })
    expect(byId.neither).toMatchObject({ tag: 'unknown' })
    expect(byId.neither).not.toHaveProperty('tag_from_code')
  })
})

describe('ouraClient collections', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const end = new Date('2026-01-03T00:00:00Z')
  const page = (data: unknown[], next_token?: string) => ({ data: { data, next_token: next_token ?? null } })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('follows next_token until Oura gives none, sending a User-Agent and the token', async () => {
    mockedAxios.get = vi
      .fn()
      .mockResolvedValueOnce(page([{ day: '2026-01-01', id: 'a' }], 'next-1'))
      .mockResolvedValueOnce(page([{ day: '2026-01-02', id: 'b' }]))

    const records = await client.getDailyActivity(start, end, 'token')

    expect(records).toEqual([
      { day: '2026-01-01', id: 'a' },
      { day: '2026-01-02', id: 'b' },
    ])
    const calls = vi.mocked(mockedAxios.get).mock.calls
    expect(calls.map(([url]) => url)).toEqual([
      'https://api.ouraring.com/v2/usercollection/daily_activity',
      'https://api.ouraring.com/v2/usercollection/daily_activity',
    ])
    expect(calls[0][1]).toEqual({
      headers: { Authorization: 'Bearer token', 'User-Agent': expect.stringMatching(/^Aurboda\//) },
      params: { end_date: '2026-01-04', start_date: '2026-01-01' },
    })
    expect(calls[1][1]?.params).toEqual({
      end_date: '2026-01-04',
      next_token: 'next-1',
      start_date: '2026-01-01',
    })
  })

  test('hands each page to the handler as it arrives', async () => {
    mockedAxios.get = vi
      .fn()
      .mockResolvedValueOnce(page([{ day: '2026-01-01', id: 'a' }], 'next-1'))
      .mockResolvedValueOnce(page([{ day: '2026-01-02', id: 'b' }]))
    const pages: unknown[][] = []

    await client.forEachPage('dailyStress', start, end, 'token', async (records) => {
      pages.push(records)
    })

    expect(pages).toEqual([[{ day: '2026-01-01', id: 'a' }], [{ day: '2026-01-02', id: 'b' }]])
  })

  test.each([
    ['getDailyResilience', 'daily_resilience'],
    ['getDailyCardiovascularAge', 'daily_cardiovascular_age'],
    ['getDailySpo2', 'daily_spo2'],
    ['getDailyStress', 'daily_stress'],
  ] as const)('%s keeps the records of the range by their day, without a timestamp', async (method, path) => {
    mockedAxios.get = vi
      .fn()
      .mockResolvedValue(
        page([
          { day: '2025-12-31', id: 'before' },
          { day: '2026-01-01', id: 'first' },
          { day: '2026-01-03', id: 'last' },
          { day: '2026-01-04', id: 'after' },
          { id: 'no-day' },
        ]),
      )

    const records = (await client[method](start, end, 'token')) as { id: string }[]

    expect(records.map(({ id }) => id)).toEqual(['first', 'last'])
    expect(vi.mocked(mockedAxios.get).mock.calls[0][0]).toBe(
      `https://api.ouraring.com/v2/usercollection/${path}`,
    )
  })

  test('getWorkouts keeps the workouts that overlap the range', async () => {
    mockedAxios.get = vi.fn().mockResolvedValue(
      page([
        { end_datetime: '2025-12-31T10:00:00Z', id: 'before', start_datetime: '2025-12-31T09:00:00Z' },
        { end_datetime: '2026-01-02T10:00:00Z', id: 'in', start_datetime: '2026-01-02T09:00:00Z' },
      ]),
    )

    const records = (await client.getWorkouts(start, end, 'token')) as { id: string }[]

    expect(records.map(({ id }) => id)).toEqual(['in'])
    expect(vi.mocked(mockedAxios.get).mock.calls[0][0]).toBe(
      'https://api.ouraring.com/v2/usercollection/workout',
    )
  })

  test('heartRateWindows cuts a range into windows of at most 30 days, oldest first', () => {
    expect(heartRateWindows(new Date('2026-01-01T00:00:00Z'), new Date('2026-03-06T00:00:00Z'))).toEqual([
      { end: new Date('2026-01-31T00:00:00Z'), start: new Date('2026-01-01T00:00:00Z') },
      { end: new Date('2026-03-02T00:00:00Z'), start: new Date('2026-01-31T00:00:00Z') },
      { end: new Date('2026-03-06T00:00:00Z'), start: new Date('2026-03-02T00:00:00Z') },
    ])
  })

  test('getHeartRate asks for each window by date-time and follows its pages', async () => {
    const row = (timestamp: string) => ({ bpm: 60, source: 'awake', timestamp })
    mockedAxios.get = vi
      .fn()
      .mockResolvedValueOnce(page([row('2026-01-05T00:00:00Z')], 'n'))
      .mockResolvedValueOnce(page([row('2026-01-06T00:00:00Z')]))
      .mockResolvedValueOnce(page([row('2026-02-05T00:00:00Z')]))

    const rows = await client.getHeartRate(
      new Date('2026-01-01T00:00:00Z'),
      new Date('2026-02-10T00:00:00Z'),
      'token',
    )

    expect(rows).toHaveLength(3)
    const params = vi.mocked(mockedAxios.get).mock.calls.map(([, config]) => config?.params)
    expect(params).toEqual([
      { end_datetime: '2026-01-31T00:00:00.000Z', start_datetime: '2026-01-01T00:00:00.000Z' },
      {
        end_datetime: '2026-01-31T00:00:00.000Z',
        next_token: 'n',
        start_datetime: '2026-01-01T00:00:00.000Z',
      },
      { end_datetime: '2026-02-10T00:00:00.000Z', start_datetime: '2026-01-31T00:00:00.000Z' },
    ])
  })

  test('getHeartRate asks for a window Oura refuses with a 400 in two halves, once', async () => {
    const refused = Object.assign(new Error('400'), { response: { status: 400 } })
    mockedAxios.get = vi.fn().mockRejectedValueOnce(refused).mockResolvedValue(page([]))

    await client.getHeartRate(new Date('2026-01-01T00:00:00Z'), new Date('2026-01-11T00:00:00Z'), 'token')

    const params = vi.mocked(mockedAxios.get).mock.calls.map(([, config]) => config?.params)
    expect(params).toEqual([
      { end_datetime: '2026-01-11T00:00:00.000Z', start_datetime: '2026-01-01T00:00:00.000Z' },
      { end_datetime: '2026-01-06T00:00:00.000Z', start_datetime: '2026-01-01T00:00:00.000Z' },
      { end_datetime: '2026-01-11T00:00:00.000Z', start_datetime: '2026-01-06T00:00:00.000Z' },
    ])

    mockedAxios.get = vi.fn().mockRejectedValue(refused)
    await expect(
      client.getHeartRate(new Date('2026-01-01T00:00:00Z'), new Date('2026-01-11T00:00:00Z'), 'token'),
    ).rejects.toBe(refused)
    expect(mockedAxios.get).toHaveBeenCalledTimes(2)
  })
})

describe('ouraClient OAuth state', () => {
  const now = new Date('2026-11-17T12:00:00Z')
  const onUserAuthenticated = vi.fn()
  const auditWarn = vi.fn()
  const authClient = ouraClient(
    async () => ({ clientId: 'client-id', clientSecret: 'client-secret' }),
    'https://example.com/api',
    { auditWarn, now: () => now, onUserAuthenticated },
  )
  const unconfigured = ouraClient(
    async () => {
      throw new Error('Oura not configured')
    },
    'https://example.com/api',
    { auditWarn, now: () => now, onUserAuthenticated },
  )

  const fakeRes = () => {
    const res = {
      end: vi.fn(),
      json: vi.fn(),
      redirect: vi.fn(),
      status: vi.fn(),
      statusCode: 200,
    }
    res.status.mockReturnValue(res)
    res.json.mockReturnValue(res)
    return res
  }

  const callback = async (query: Record<string, unknown>, target = authClient) => {
    const res = fakeRes()
    await target.authCb({ query } as unknown as Request, res as unknown as Response)
    return res.redirect.mock.calls[0]?.[0] as string
  }

  const stateFor = (user: string, at = now) => signOAuthState({ provider: 'oura', user }, 'client-secret', at)

  const expectNothingTouched = () => {
    expect(schemaInitialized).not.toHaveBeenCalled()
    expect(initializeSchema).not.toHaveBeenCalled()
    expect(mockedAxios.post).not.toHaveBeenCalled()
    expect(mockedAxios.get).not.toHaveBeenCalled()
    expect(upsertOAuthToken).not.toHaveBeenCalled()
    expect(onUserAuthenticated).not.toHaveBeenCalled()
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockedAxios.post = vi.fn().mockResolvedValue({
      data: { access_token: 'access', expires_in: 3600, refresh_token: 'refresh', scope: 'daily heartrate' },
    })
    mockedAxios.get = vi.fn().mockResolvedValue({ data: { id: 'oura-user-1' } })
  })

  test('getAuthorizeUrl sends a state that verifies to the requesting user', async () => {
    const res = fakeRes()
    await authClient.getAuthorizeUrl({ user: 'alice' } as unknown as Request, res as unknown as Response)

    const { url } = res.json.mock.calls[0][0] as { url: string }
    const state = new URL(url).searchParams.get('state') ?? ''
    expect(verifyOAuthState(state, { provider: 'oura' }, 'client-secret', now)).toBe('alice')
  })

  test('getAuthorizeUrl answers 401 without a user', async () => {
    const res = fakeRes()
    await authClient.getAuthorizeUrl({} as unknown as Request, res as unknown as Response)

    expect(res.status).toHaveBeenCalledWith(401)
  })

  test('authCb hands the code and state to the page, with no token request and no write', async () => {
    const state = stateFor('alice')
    const target = new URL(await callback({ code: 'the-code', state }), 'https://web.example.test')

    expect(target.pathname).toBe('/data-sources/oura')
    expect(target.searchParams.get('oura_code')).toBe('the-code')
    expect(target.searchParams.get('oura_state')).toBe(state)
    expectNothingTouched()
  })

  test.each([
    ['a bare username', 'alice'],
    ['another secret', signOAuthState({ provider: 'oura', user: 'alice' }, 'other-secret', now)],
    ['an expired state', stateFor('alice', new Date(now.getTime() - SIGNED_STATE_MAX_AGE_MS - 1))],
    ['a Strava state', signOAuthState({ provider: 'strava', user: 'alice' }, 'client-secret', now)],
  ])('authCb rejects %s as invalid_state and touches nothing', async (_, state) => {
    expect(await callback({ code: 'the-code', state })).toBe('/data-sources/oura?error=invalid_state')
    expectNothingTouched()
  })

  test.each([
    ['a missing code', { state: stateFor('alice') }],
    ['a missing state', { code: 'the-code' }],
    ['a repeated code', { code: ['the-code', 'other'], state: stateFor('alice') }],
    ['a repeated state', { code: 'the-code', state: [stateFor('alice'), stateFor('alice')] }],
    ['an error parameter', { error: 'access_denied' }],
  ])('authCb rejects %s as auth_failed and touches nothing', async (_, query) => {
    expect(await callback(query)).toBe('/data-sources/oura?error=auth_failed')
    expectNothingTouched()
  })

  test('authCb answers not_configured without server credentials', async () => {
    expect(await callback({ code: 'the-code', state: stateFor('alice') }, unconfigured)).toBe(
      '/data-sources/oura?error=not_configured',
    )
  })

  test('complete refuses a sign-in started by another account before any request', async () => {
    expect(await authClient.complete('alice', 'the-code', stateFor('bob'))).toEqual({
      ok: false,
      reason: 'wrong_user',
    })
    expectNothingTouched()
    expect(auditWarn.mock.calls).toEqual([
      ['alice', 'auth', 'Oura sign-in started by another account was refused'],
    ])
  })

  test('complete answers invalid_state for an expired or tampered state', async () => {
    const expired = stateFor('alice', new Date(now.getTime() - SIGNED_STATE_MAX_AGE_MS - 1))
    expect(await authClient.complete('alice', 'the-code', expired)).toEqual({
      ok: false,
      reason: 'invalid_state',
    })
    expect(await authClient.complete('alice', 'the-code', `${stateFor('alice')}x`)).toEqual({
      ok: false,
      reason: 'invalid_state',
    })
    expectNothingTouched()
  })

  test('complete answers not_configured without server credentials', async () => {
    expect(await unconfigured.complete('alice', 'the-code', stateFor('alice'))).toEqual({
      ok: false,
      reason: 'not_configured',
    })
    expectNothingTouched()
  })

  test('complete stores the token and the Oura user mapping for the signed-in user', async () => {
    vi.mocked(schemaInitialized).mockResolvedValue(false)

    expect(await authClient.complete('alice', 'the-code', stateFor('alice'))).toEqual({ ok: true })

    expect(initializeSchema).toHaveBeenCalledWith('alice')
    expect(mockedAxios.post).toHaveBeenCalledTimes(1)
    const tokenUrl = new URL(vi.mocked(mockedAxios.post).mock.calls[0][0] as string)
    expect(tokenUrl.origin + tokenUrl.pathname).toBe('https://cloud.ouraring.com/oauth/token')
    expect(tokenUrl.searchParams.get('code')).toBe('the-code')
    expect(tokenUrl.searchParams.get('redirect_uri')).toBe('https://example.com/api/auth/ouracb')
    expect(vi.mocked(mockedAxios.post).mock.calls[0][2]).toEqual({
      headers: { 'User-Agent': expect.stringMatching(/^Aurboda\//) },
    })
    expect(upsertOAuthToken).toHaveBeenCalledWith('alice', {
      access_token: 'access',
      expires_at: new Date('2026-11-17T13:00:00Z'),
      provider: 'oura',
      refresh_token: 'refresh',
      scopes: ['daily', 'heartrate'],
    })
    expect(onUserAuthenticated).toHaveBeenCalledWith('oura-user-1', 'alice')
  })

  test('complete answers auth_failed when the exchange fails, storing nothing and auditing no secret', async () => {
    vi.mocked(schemaInitialized).mockResolvedValue(true)
    mockedAxios.post = vi.fn().mockRejectedValue(new Error('400 for the-code with client-secret'))

    expect(await authClient.complete('alice', 'the-code', stateFor('alice'))).toEqual({
      ok: false,
      reason: 'auth_failed',
    })

    expect(upsertOAuthToken).not.toHaveBeenCalled()
    expect(onUserAuthenticated).not.toHaveBeenCalled()
    expect(auditWarn).toHaveBeenCalledWith('alice', 'auth', 'Oura OAuth connection failed', expect.anything())
    const audited = JSON.stringify(auditWarn.mock.calls)
    expect(audited).not.toContain('the-code')
    expect(audited).not.toContain('client-secret')
  })

  const revokeCall = [
    'https://api.ouraring.com/oauth/revoke',
    undefined,
    { headers: { 'User-Agent': expect.stringMatching(/^Aurboda\//) }, params: { access_token: 'access' } },
  ]

  test('complete revokes the grant at Oura when the token write fails', async () => {
    vi.mocked(schemaInitialized).mockResolvedValue(true)
    vi.mocked(upsertOAuthToken).mockRejectedValueOnce(new Error('connection reset'))

    expect(await authClient.complete('alice', 'the-code', stateFor('alice'))).toEqual({
      ok: false,
      reason: 'auth_failed',
    })

    expect(mockedAxios.post).toHaveBeenLastCalledWith(...revokeCall)
    expect(deleteOAuthToken).not.toHaveBeenCalled()
    expect(onUserAuthenticated).not.toHaveBeenCalled()
    expect(auditWarn.mock.calls.map((call) => call[2])).toEqual([
      'Oura OAuth connection failed',
      'Oura grant revoked after the connection failed',
    ])
  })

  test('complete revokes the grant and clears the stored token when the user mapping fails', async () => {
    vi.mocked(schemaInitialized).mockResolvedValue(true)
    onUserAuthenticated.mockRejectedValueOnce(new Error('mapping write failed'))

    expect(await authClient.complete('alice', 'the-code', stateFor('alice'))).toEqual({
      ok: false,
      reason: 'auth_failed',
    })

    expect(mockedAxios.post).toHaveBeenLastCalledWith(...revokeCall)
    expect(deleteOAuthToken).toHaveBeenCalledWith('alice', 'oura')
  })

  test('complete still answers auth_failed and audits when the revoke fails too', async () => {
    vi.mocked(schemaInitialized).mockResolvedValue(true)
    vi.mocked(upsertOAuthToken).mockRejectedValueOnce(new Error('connection reset'))
    mockedAxios.post = vi
      .fn()
      .mockResolvedValueOnce({ data: { access_token: 'access', expires_in: 3600, refresh_token: 'refresh' } })
      .mockRejectedValueOnce(new Error('503 from revoke?access_token=access'))

    expect(await authClient.complete('alice', 'the-code', stateFor('alice'))).toEqual({
      ok: false,
      reason: 'auth_failed',
    })

    expect(mockedAxios.post).toHaveBeenLastCalledWith(...revokeCall)
    expect(auditWarn.mock.calls.map((call) => call[2])).toEqual([
      'Oura OAuth connection failed',
      'Oura grant could not be revoked after the connection failed',
    ])
    expect(JSON.stringify(auditWarn.mock.calls)).not.toContain('access_token=access')
  })
})
