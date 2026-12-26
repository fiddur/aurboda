import type { AxiosRequestConfig } from 'axios'

import { AxiosError, AxiosHeaders } from 'axios'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { ScreentimeCategory } from '../db/types.ts'

import {
  batchUpdateResolvedCategory,
  getAllProductivityForCategorization,
  getScreentimeCategories,
  insertAuditLog,
  isRecategorizationLockHeld,
  withRecategorizationLock,
} from '../db/index.ts'
import { failingUserRegex, inProcessUserRegex } from '../test/in-process-user-regex.ts'
import { rebuildScreentimeSpans } from './rebuild-screentime-spans.ts'
import { SafeFetchError } from './safe-fetch.ts'
import { getScoreForCategory } from './screentime-activities.ts'
import {
  activityWatchAllowsPrivateAddresses,
  AwCategoryFetchError,
  type AwSettingsHttp,
  categorizeRecords,
  convertAwCategories,
  createFetchAwCategories,
  getColorForCategory,
  isRecategorizing,
  PRIVATE_ACTIVITYWATCH_ADDRESS_MESSAGE,
  recategorizeAll,
} from './screentime-categories.ts'
import { categoryResolver } from './screentime-rules.ts'
import { userRegex } from './user-regex.ts'

vi.mock('../db/index.ts', () => ({
  batchUpdateResolvedCategory: vi.fn(),
  getAllProductivityForCategorization: vi.fn(),
  getScreentimeCategories: vi.fn(),
  insertAuditLog: vi.fn(async () => undefined),
  isRecategorizationLockHeld: vi.fn(async () => false),
  withRecategorizationLock: vi.fn((_user: string, fn: () => Promise<unknown>) => fn()),
}))

vi.mock('./rebuild-screentime-spans.ts', () => ({
  rebuildScreentimeSpans: vi.fn(),
}))

const makeCategory = (
  partial: Partial<ScreentimeCategory> & Pick<ScreentimeCategory, 'name'>,
): ScreentimeCategory => ({
  color: undefined,
  created_at: new Date(),
  id: `id-${partial.name.join('-')}`,
  ignore_case: true,
  rule_regex: undefined,
  rule_type: 'none',
  score: undefined,
  sort_order: 0,
  updated_at: new Date(),
  ...partial,
})

const sampleCategories: ScreentimeCategory[] = [
  makeCategory({
    color: '#22c55e',
    name: ['Work'],
    rule_regex: 'Google Docs|libreoffice',
    rule_type: 'regex',
    score: 2,
  }),
  makeCategory({
    name: ['Work', 'Programming'],
    rule_regex: 'GitHub|Stack Overflow|vscode|Visual Studio Code',
    rule_type: 'regex',
  }),
  makeCategory({
    name: ['Work', 'Programming', 'ActivityWatch'],
    rule_regex: 'ActivityWatch|aw-',
    rule_type: 'regex',
  }),
  makeCategory({
    color: '#ef4444',
    name: ['Media'],
    rule_type: 'none',
    score: -1,
  }),
  makeCategory({
    color: '#f97316',
    name: ['Media', 'Games'],
    rule_regex: 'Minecraft|Steam',
    rule_type: 'regex',
  }),
  makeCategory({
    name: ['Media', 'Video'],
    rule_regex: 'YouTube|Netflix|VLC',
    rule_type: 'regex',
  }),
  makeCategory({
    color: '#eab308',
    name: ['Media', 'Social Media'],
    rule_regex: 'reddit|Facebook|Twitter',
    rule_type: 'regex',
    score: -2,
  }),
]

describe('getColorForCategory', () => {
  test('returns exact match color', () => {
    expect(getColorForCategory(['Work'], sampleCategories)).toBe('#22c55e')
  })

  test('returns parent color when child has no color', () => {
    // Work > Programming has no color; Work has #22c55e
    expect(getColorForCategory(['Work', 'Programming'], sampleCategories)).toBe('#22c55e')
  })

  test('returns grandparent color when intermediate has no color', () => {
    // Work > Programming > ActivityWatch → Programming has no color → Work has #22c55e
    expect(getColorForCategory(['Work', 'Programming', 'ActivityWatch'], sampleCategories)).toBe('#22c55e')
  })

  test('returns child color when set directly', () => {
    expect(getColorForCategory(['Media', 'Games'], sampleCategories)).toBe('#f97316')
  })

  test('returns undefined when no color in hierarchy', () => {
    // Non-existent path
    expect(getColorForCategory(['Unknown'], sampleCategories)).toBeUndefined()
  })

  test('returns parent color for Video (no own color)', () => {
    // Media > Video has no color; Media has #ef4444
    expect(getColorForCategory(['Media', 'Video'], sampleCategories)).toBe('#ef4444')
  })
})

describe('getScoreForCategory', () => {
  test('returns exact match score', () => {
    expect(getScoreForCategory(['Work'], sampleCategories)).toBe(2)
  })

  test('inherits parent score when child has none', () => {
    // Work > Programming has no score; Work has 2
    expect(getScoreForCategory(['Work', 'Programming'], sampleCategories)).toBe(2)
  })

  test('returns child-specific score over parent', () => {
    // Media > Social Media has score -2, overriding Media's -1
    expect(getScoreForCategory(['Media', 'Social Media'], sampleCategories)).toBe(-2)
  })

  test('returns parent score for Games (no own score)', () => {
    expect(getScoreForCategory(['Media', 'Games'], sampleCategories)).toBe(-1)
  })

  test('returns undefined for unknown path', () => {
    expect(getScoreForCategory(['Unknown'], sampleCategories)).toBeUndefined()
  })

  test('handles zero score correctly (not falsy)', () => {
    const withZero = [...sampleCategories, makeCategory({ name: ['Comms'], score: 0 })]
    expect(getScoreForCategory(['Comms'], withZero)).toBe(0)
  })
})

describe('convertAwCategories', () => {
  test('converts AW categories to create body format', () => {
    const awCategories = [
      {
        data: { color: '#ff0000', score: 2 },
        name: ['Work'],
        rule: { ignore_case: true, regex: 'vscode', type: 'regex' as const },
      },
      {
        name: ['Work', 'Programming'],
        rule: { regex: 'GitHub', type: 'regex' as const },
      },
    ]

    const result = convertAwCategories(awCategories)
    expect(result).toHaveLength(2)

    expect(result[0]).toEqual({
      color: '#ff0000',
      ignore_case: true,
      name: ['Work'],
      rule_regex: 'vscode',
      rule_type: 'regex',
      score: 2,
      sort_order: 0,
    })

    expect(result[1]).toEqual({
      color: undefined,
      ignore_case: true, // default
      name: ['Work', 'Programming'],
      rule_regex: 'GitHub',
      rule_type: 'regex',
      score: undefined,
      sort_order: 1,
    })
  })

  test('filters out Uncategorized', () => {
    const awCategories = [
      {
        name: ['Uncategorized'],
        rule: { type: null },
      },
      {
        name: ['Work'],
        rule: { regex: 'code', type: 'regex' as const },
      },
    ]

    const result = convertAwCategories(awCategories)
    expect(result).toHaveLength(1)
    expect(result[0].name).toEqual(['Work'])
  })

  test('converts none-type rules correctly', () => {
    const awCategories = [
      {
        name: ['Media'],
        rule: { type: 'none' as const },
      },
    ]

    const result = convertAwCategories(awCategories)
    expect(result[0].rule_type).toBe('none')
    expect(result[0].rule_regex).toBeUndefined()
  })

  test('handles null rule type', () => {
    const awCategories = [
      {
        name: ['Other'],
        rule: { type: null },
      },
    ]

    const result = convertAwCategories(awCategories)
    expect(result[0].rule_type).toBe('none')
  })
})

describe('categorizeRecords', () => {
  test('sets the category of each record, clearing one that no longer matches', async () => {
    const records = [
      { activity: 'vscode', resolved_category: null },
      { activity: 'firefox', title: 'reddit' },
      { activity: 'unknown', resolved_category: ['Work'] },
    ]

    await categorizeRecords(
      records,
      categoryResolver('user', sampleCategories, { runner: inProcessUserRegex }),
    )

    expect(records.map((record) => record.resolved_category)).toEqual([
      ['Work', 'Programming'],
      ['Media', 'Social Media'],
      undefined,
    ])
  })
})

describe('recategorizeAll', () => {
  const spans = { deduplicated: 1, removed: 2, upserted: 3 }

  beforeEach(() => {
    vi.mocked(getScreentimeCategories).mockReset().mockResolvedValue(sampleCategories)
    vi.mocked(batchUpdateResolvedCategory).mockReset().mockResolvedValue(undefined)
    vi.mocked(rebuildScreentimeSpans).mockReset().mockResolvedValue(spans)
  })

  test('rebuilds spans when a record changed category', async () => {
    vi.mocked(getAllProductivityForCategorization).mockResolvedValue([
      { activity: 'vscode', id: 'r1', resolved_category: ['Work', 'Programming'], has_segments: false },
      { activity: 'Steam', id: 'r2', resolved_category: ['Work'], has_segments: false },
    ])

    const result = await recategorizeAll('user')

    expect(result).toEqual({ records_updated: 1, spans })
    expect(rebuildScreentimeSpans).toHaveBeenCalledWith('user')
    expect(batchUpdateResolvedCategory).toHaveBeenCalledWith('user', [
      { id: 'r2', resolved_category: ['Media', 'Games'] },
    ])
  })

  test('skips the rebuild when every record resolves to what it already had', async () => {
    vi.mocked(getAllProductivityForCategorization).mockResolvedValue([
      { activity: 'vscode', id: 'r1', resolved_category: ['Work', 'Programming'], has_segments: false },
      { activity: 'unknown-app', id: 'r2', resolved_category: null, has_segments: false },
    ])

    const result = await recategorizeAll('user')

    expect(result).toEqual({ records_updated: 0 })
    expect(rebuildScreentimeSpans).not.toHaveBeenCalled()
    expect(batchUpdateResolvedCategory).not.toHaveBeenCalled()
  })

  test('rebuilds anyway when asked to, even with nothing to recategorize', async () => {
    vi.mocked(getAllProductivityForCategorization).mockResolvedValue([])

    const result = await recategorizeAll('user', { rebuildSpans: true })

    expect(result).toEqual({ records_updated: 0, spans })
    expect(rebuildScreentimeSpans).toHaveBeenCalledWith('user')
  })

  test('an invalid rule is skipped with one warning; the others still categorise', async () => {
    vi.mocked(getScreentimeCategories).mockResolvedValue([
      makeCategory({ name: ['Broken'], rule_regex: '(', rule_type: 'regex' }),
      ...sampleCategories,
    ])
    vi.mocked(getAllProductivityForCategorization).mockResolvedValue(
      Array.from({ length: 501 }, (_, i) => ({
        activity: 'vscode',
        has_segments: false,
        id: `r${i}`,
        resolved_category: null,
      })),
    )

    expect((await recategorizeAll('user')).records_updated).toBe(501)
    expect(vi.mocked(insertAuditLog).mock.calls).toEqual([
      [
        'user',
        'warn',
        'sync',
        'Screen time category rules skipped: Broken (not a valid regular expression)',
        { category_ids: ['id-Broken'] },
      ],
    ])
  })

  test.each([
    {
      failure: 'timeout' as const,
      updates: [
        { id: 'new', resolved_category: ['Media', 'Games'] },
        { id: 'moved', resolved_category: ['Media', 'Games'] },
      ],
    },
    {
      failure: 'invalid' as const,
      updates: [
        { id: 'lost', resolved_category: null },
        { id: 'shallower', resolved_category: ['Work'] },
        { id: 'new', resolved_category: ['Media', 'Games'] },
        { id: 'moved', resolved_category: ['Media', 'Games'] },
      ],
    },
  ])('a rule that fails with $failure', async ({ failure, updates }) => {
    const failing = failingUserRegex({ 'GitHub|Stack Overflow|vscode|Visual Studio Code': failure })
    const matchRecords = vi.spyOn(userRegex, 'matchRecords').mockImplementation(failing.matchRecords)
    vi.mocked(getAllProductivityForCategorization).mockResolvedValue([
      { activity: 'vscode', has_segments: false, id: 'lost', resolved_category: ['Work', 'Programming'] },
      {
        activity: 'vscode',
        has_segments: false,
        id: 'shallower',
        resolved_category: ['Work', 'Programming'],
        title: 'libreoffice',
      },
      { activity: 'Steam', has_segments: false, id: 'new', resolved_category: null },
      { activity: 'Steam', has_segments: false, id: 'moved', resolved_category: ['Work', 'Programming'] },
    ])

    try {
      await recategorizeAll(`failing-${failure}`)
    } finally {
      matchRecords.mockRestore()
    }

    expect(vi.mocked(batchUpdateResolvedCategory).mock.calls).toEqual([[`failing-${failure}`, updates]])
  })

  test("runs inside the user's recategorization lock", async () => {
    const order: string[] = []
    vi.mocked(withRecategorizationLock).mockImplementationOnce(async (_user, fn) => {
      order.push('locked')
      const result = await fn()
      order.push('unlocked')
      return result
    })
    vi.mocked(getAllProductivityForCategorization).mockImplementationOnce(async () => {
      order.push('read')
      return []
    })

    await recategorizeAll('locking')

    expect(withRecategorizationLock).toHaveBeenCalledWith('locking', expect.any(Function))
    expect(order).toEqual(['locked', 'read', 'unlocked'])
  })
})

describe('recategorizeAll, one run at a time per user', () => {
  const spans = { deduplicated: 0, removed: 0, upserted: 0 }
  type Records = Awaited<ReturnType<typeof getAllProductivityForCategorization>>
  let held: Array<{ resolve: (records: Records) => void; reject: (error: Error) => void }>

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  beforeEach(() => {
    held = []
    vi.mocked(getScreentimeCategories).mockReset().mockResolvedValue(sampleCategories)
    vi.mocked(batchUpdateResolvedCategory).mockReset().mockResolvedValue(undefined)
    vi.mocked(rebuildScreentimeSpans).mockReset().mockResolvedValue(spans)
    vi.mocked(getAllProductivityForCategorization)
      .mockReset()
      .mockImplementation(
        () =>
          new Promise<Records>((resolve, reject) => {
            held.push({ reject, resolve })
          }),
      )
  })

  test('starts a second call only after the first finished', async () => {
    const first = recategorizeAll('serial')
    const second = recategorizeAll('serial')
    await flush()
    expect(held).toHaveLength(1)

    held[0].resolve([])
    await first
    await flush()
    expect(held).toHaveLength(2)

    held[1].resolve([])
    expect(await second).toEqual({ records_updated: 0 })
  })

  test('calls during a run share one follow-up run, which rebuilds when any of them asked', async () => {
    const first = recategorizeAll('shared')
    const followUps = [
      recategorizeAll('shared'),
      recategorizeAll('shared', { rebuildSpans: true }),
      recategorizeAll('shared'),
    ]
    await flush()
    held[0].resolve([])
    await first
    await flush()
    expect(held).toHaveLength(2)

    held[1].resolve([])
    const results = await Promise.all(followUps)

    expect(held).toHaveLength(2)
    expect(results).toEqual([
      { records_updated: 0, spans },
      { records_updated: 0, spans },
      { records_updated: 0, spans },
    ])
    expect(rebuildScreentimeSpans).toHaveBeenCalledTimes(1)
  })

  test('isRecategorizing is true while running or waiting, and false after, also after a failure', async () => {
    expect(await isRecategorizing('status')).toBe(false)
    const first = recategorizeAll('status')
    expect(await isRecategorizing('status')).toBe(true)
    const second = recategorizeAll('status')
    await flush()

    held[0].reject(new Error('boom'))
    await expect(first).rejects.toThrow('boom')
    await flush()
    expect(await isRecategorizing('status')).toBe(true)

    held[1].resolve([])
    expect(await second).toEqual({ records_updated: 0 })
    await flush()
    expect(await isRecategorizing('status')).toBe(false)

    const failing = recategorizeAll('status')
    await flush()
    held[2].reject(new Error('again'))
    await expect(failing).rejects.toThrow('again')
    await flush()
    expect(await isRecategorizing('status')).toBe(false)

    const next = recategorizeAll('status')
    await flush()
    held[3].resolve([])
    expect(await next).toEqual({ records_updated: 0 })
  })

  test('isRecategorizing asks the database whether a run holds the lock on another process', async () => {
    vi.mocked(isRecategorizationLockHeld).mockResolvedValueOnce(true)

    expect(await isRecategorizing('elsewhere')).toBe(true)
    expect(isRecategorizationLockHeld).toHaveBeenCalledWith('elsewhere')
    expect(await isRecategorizing('elsewhere')).toBe(false)
  })

  test('isRecategorizing does not ask the database while this process runs one', async () => {
    vi.mocked(isRecategorizationLockHeld).mockClear()
    const run = recategorizeAll('here')

    expect(await isRecategorizing('here')).toBe(true)
    expect(isRecategorizationLockHeld).not.toHaveBeenCalled()

    await flush()
    held[0].resolve([])
    await run
  })

  test("runs another user's recategorization independently", async () => {
    const mine = recategorizeAll('alice')
    const theirs = recategorizeAll('bob')
    await flush()
    expect(held).toHaveLength(2)
    expect(await isRecategorizing('alice')).toBe(true)
    expect(await isRecategorizing('bob')).toBe(true)

    held[1].resolve([])
    await theirs
    await flush()
    expect(await isRecategorizing('bob')).toBe(false)
    expect(await isRecategorizing('alice')).toBe(true)

    held[0].resolve([])
    await mine
  })
})

describe('createFetchAwCategories', () => {
  const classes = [{ name: ['Work'], rule: { regex: 'code', type: 'regex' } }]

  const recording = (reply: () => Promise<{ data: unknown }>) => {
    const calls: { url: string; config: AxiosRequestConfig }[] = []
    const http: AwSettingsHttp = async (url, config) => {
      calls.push({ config, url })
      return reply()
    }
    return { calls, http }
  }

  const publicOnly = async (url: string) => {
    const host = new URL(url).hostname
    if (host === 'localhost' || host.startsWith('192.168.')) {
      throw new SafeFetchError(`Refusing to fetch a private address (${host})`, 'private_address')
    }
  }

  const failureOf = async (promise: Promise<unknown>): Promise<AwCategoryFetchError> => {
    try {
      await promise
    } catch (error) {
      expect(error).toBeInstanceOf(AwCategoryFetchError)
      return error as AwCategoryFetchError
    }
    throw new Error('expected a rejection')
  }

  const axiosFailure = (code: string, status?: number, statusText = '') => {
    const config = { headers: new AxiosHeaders() }
    const response = status === undefined ? undefined : { config, data: '', headers: {}, status, statusText }
    return new AxiosError('request failed', code, config, undefined, response)
  }

  test("returns the settings' classes from a public address, pinned to checked addresses", async () => {
    const { calls, http } = recording(async () => ({ data: { classes, theme: 'dark' } }))
    const fetchAw = createFetchAwCategories({ allowPrivate: false, assertPublic: publicOnly, http })

    expect(await fetchAw('https://aw.example.org/')).toEqual(classes)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://aw.example.org/api/0/settings')
    expect(calls[0].config.maxRedirects).toBe(0)
    expect(calls[0].config.timeout).toBeGreaterThan(0)
    expect(calls[0].config.maxContentLength).toBeGreaterThan(0)
    expect(calls[0].config.httpAgent?.options.lookup).toBeTypeOf('function')
    expect(calls[0].config.httpsAgent?.options.lookup).toBeTypeOf('function')
    expect(calls[0].config.proxy).toBe(false)
  })

  test('refuses a private address with 400 and names the admin setting, without a request', async () => {
    const { calls, http } = recording(async () => ({ data: { classes } }))
    const fetchAw = createFetchAwCategories({ allowPrivate: false, assertPublic: publicOnly, http })

    const failure = await failureOf(fetchAw('http://localhost:5600'))

    expect(failure.status).toBe(400)
    expect(failure.message).toBe(PRIVATE_ACTIVITYWATCH_ADDRESS_MESSAGE)
    expect(failure.message).toContain('ACTIVITYWATCH_ALLOW_PRIVATE_ADDRESSES=true')
    expect(calls).toHaveLength(0)
  })

  test('refuses with 400 when the pinned connection lands on a private address', async () => {
    const { http } = recording(async () => {
      throw axiosFailure('private_address')
    })
    const fetchAw = createFetchAwCategories({ allowPrivate: false, assertPublic: async () => {}, http })

    const failure = await failureOf(fetchAw('https://rebinding.example.org'))

    expect(failure.status).toBe(400)
    expect(failure.message).toBe(PRIVATE_ACTIVITYWATCH_ADDRESS_MESSAGE)
  })

  test('with private addresses allowed, skips the guard and the pinned agents', async () => {
    const assertPublic = vi.fn(publicOnly)
    const { calls, http } = recording(async () => ({ data: { classes } }))
    const fetchAw = createFetchAwCategories({ allowPrivate: true, assertPublic, http })

    expect(await fetchAw('http://localhost:5600')).toEqual(classes)
    expect(assertPublic).not.toHaveBeenCalled()
    expect(calls[0].url).toBe('http://localhost:5600/api/0/settings')
    expect(calls[0].config.httpAgent).toBeUndefined()
    expect(calls[0].config.httpsAgent).toBeUndefined()
    expect(calls[0].config.proxy).toBeUndefined()
    expect(calls[0].config.maxRedirects).toBe(0)
  })

  test('answers 502 with the upstream status when ActivityWatch answers non-2xx', async () => {
    const { http } = recording(async () => {
      throw axiosFailure('ERR_BAD_RESPONSE', 503, 'Service Unavailable')
    })
    const fetchAw = createFetchAwCategories({ allowPrivate: false, assertPublic: publicOnly, http })

    const failure = await failureOf(fetchAw('https://aw.example.org'))

    expect(failure.status).toBe(502)
    expect(failure.message).toBe('ActivityWatch answered 503 Service Unavailable')
  })

  test('answers 502 naming the origin and the code when ActivityWatch cannot be reached', async () => {
    const { http } = recording(async () => {
      throw axiosFailure('ECONNREFUSED')
    })
    const fetchAw = createFetchAwCategories({ allowPrivate: true, http })

    const failure = await failureOf(fetchAw('http://aw.lan:5600/'))

    expect(failure.status).toBe(502)
    expect(failure.message).toBe('Could not reach ActivityWatch at http://aw.lan:5600 (ECONNREFUSED)')
  })

  test('answers 502 when the host does not resolve', async () => {
    const { http } = recording(async () => ({ data: { classes } }))
    const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND aw.invalid'), { code: 'ENOTFOUND' })
    const fetchAw = createFetchAwCategories({
      allowPrivate: false,
      assertPublic: async () => {
        throw notFound
      },
      http,
    })

    const failure = await failureOf(fetchAw('https://aw.invalid'))

    expect(failure.status).toBe(502)
    expect(failure.message).toBe('Could not reach ActivityWatch at https://aw.invalid (ENOTFOUND)')
  })

  test.each([{ theme: 'dark' }, { classes: 'nope' }, '<html></html>', null])(
    'answers 502 when the settings hold no categories (%j)',
    async (data) => {
      const { http } = recording(async () => ({ data }))
      const fetchAw = createFetchAwCategories({ allowPrivate: false, assertPublic: publicOnly, http })

      const failure = await failureOf(fetchAw('https://aw.example.org'))

      expect(failure.status).toBe(502)
      expect(failure.message).toBe('No categories found in ActivityWatch settings')
    },
  )

  test.each(['not a url', 'ftp://aw.example.org', 'file:///etc/passwd'])(
    'answers 400 for %s, without a request',
    async (serverUrl) => {
      const { calls, http } = recording(async () => ({ data: { classes } }))
      const fetchAw = createFetchAwCategories({ allowPrivate: true, http })

      const failure = await failureOf(fetchAw(serverUrl))

      expect(failure.status).toBe(400)
      expect(failure.message).toBe('The ActivityWatch URL is not a valid http(s) URL')
      expect(calls).toHaveLength(0)
    },
  )
})

describe('activityWatchAllowsPrivateAddresses', () => {
  test('only the exact value true allows private addresses', () => {
    expect(activityWatchAllowsPrivateAddresses({ ACTIVITYWATCH_ALLOW_PRIVATE_ADDRESSES: 'true' })).toBe(true)
    expect(activityWatchAllowsPrivateAddresses({ ACTIVITYWATCH_ALLOW_PRIVATE_ADDRESSES: '1' })).toBe(false)
    expect(activityWatchAllowsPrivateAddresses({})).toBe(false)
  })
})
