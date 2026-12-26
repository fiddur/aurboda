import type { AxiosRequestConfig } from 'axios'

import { AxiosError, AxiosHeaders } from 'axios'
import { inspect } from 'node:util'
import { describe, expect, test } from 'vitest'

import { SafeFetchError } from '../../services/safe-fetch.ts'
import { basicAuthorization } from './credentials.ts'
import {
  calendarAllowsPrivateAddresses,
  createFetchIcs,
  IcsFetchError,
  type IcsHttp,
  INSECURE_CREDENTIALS_MESSAGE,
  PRIVATE_CALENDAR_ADDRESS_MESSAGE,
  webcalAsHttps,
} from './fetch.ts'

const SECRET_URL = 'https://calendar.example.org/ical/secret-token-abc123/basic.ics'
const REFUSED_401 =
  'The calendar refused the request (401 Unauthorized). Check its user name and password; Nextcloud wants an app password.'
const ICS = 'BEGIN:VCALENDAR\nEND:VCALENDAR'

type Reply = { status: number; data?: unknown; location?: string }

const scripted = (replies: Record<string, Reply>) => {
  const calls: { url: string; config: AxiosRequestConfig }[] = []
  const http: IcsHttp = async (url, config) => {
    calls.push({ config, url })
    const reply = replies[url]
    if (!reply) throw new Error(`unexpected request to ${url}`)
    return {
      data: reply.data,
      headers: reply.location === undefined ? {} : { location: reply.location },
      status: reply.status,
    }
  }
  return { calls, http }
}

const publicOnly = async (url: string) => {
  const host = new URL(url).hostname
  if (host === 'localhost' || host.startsWith('10.') || host.startsWith('169.254.')) {
    throw new SafeFetchError(`Refusing to fetch a private address (${host})`, 'private_address')
  }
}

const messageOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (error) {
    return (error as Error).message
  }
  throw new Error('expected a rejection')
}

describe('createFetchIcs', () => {
  test('returns the feed text, without following redirects on its own and pinned to checked addresses', async () => {
    const { calls, http } = scripted({ [SECRET_URL]: { data: ICS, status: 200 } })
    const body = await createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })(SECRET_URL)
    expect(body).toBe(ICS)
    expect(calls).toHaveLength(1)
    expect(calls[0].config.maxRedirects).toBe(0)
    expect(calls[0].config.httpsAgent?.options.lookup).toBeTypeOf('function')
    expect(calls[0].config.httpAgent?.options.lookup).toBeTypeOf('function')
    expect(calls[0].config.proxy).toBe(false)
  })

  test('refuses a private address before any request, naming the admin setting', async () => {
    const { calls, http } = scripted({})
    const fetchIcs = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })
    expect(await messageOf(fetchIcs('http://localhost:8080/cal.ics'))).toBe(PRIVATE_CALENDAR_ADDRESS_MESSAGE)
    expect(await messageOf(fetchIcs('http://169.254.169.254/latest/meta-data/'))).toContain(
      'CALENDAR_ALLOW_PRIVATE_ADDRESSES',
    )
    expect(calls).toEqual([])
  })

  test('the real guard refuses a loopback literal', async () => {
    const { calls, http } = scripted({})
    const message = await messageOf(createFetchIcs({ allowPrivate: false, http })('http://127.0.0.1/cal.ics'))
    expect(message).toBe(PRIVATE_CALENDAR_ADDRESS_MESSAGE)
    expect(calls).toEqual([])
  })

  test('follows a redirect to a public address, relative ones included', async () => {
    const { calls, http } = scripted({
      'https://calendar.example.org/feed': { location: '/v2/feed.ics', status: 302 },
      'https://calendar.example.org/v2/feed.ics': {
        location: 'https://cdn.example.net/feed.ics',
        status: 301,
      },
      'https://cdn.example.net/feed.ics': { data: ICS, status: 200 },
    })
    const fetchIcs = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })
    expect(await fetchIcs('https://calendar.example.org/feed')).toBe(ICS)
    expect(calls.map((call) => call.url)).toEqual([
      'https://calendar.example.org/feed',
      'https://calendar.example.org/v2/feed.ics',
      'https://cdn.example.net/feed.ics',
    ])
  })

  test('refuses a redirect that leads to a private address', async () => {
    const { calls, http } = scripted({
      'https://calendar.example.org/feed': { location: 'http://10.0.0.5/admin', status: 302 },
    })
    const fetchIcs = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })
    expect(await messageOf(fetchIcs('https://calendar.example.org/feed'))).toBe(
      PRIVATE_CALENDAR_ADDRESS_MESSAGE,
    )
    expect(calls).toHaveLength(1)
  })

  test('fetches a webcal link over https, checked like any other URL', async () => {
    const { calls, http } = scripted({ [SECRET_URL]: { data: ICS, status: 200 } })
    const fetchIcs = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })
    const link = SECRET_URL.replace('https://', '')

    expect(await fetchIcs(`webcal://${link}`)).toBe(ICS)
    expect(await fetchIcs(`webcals://${link}`)).toBe(ICS)
    expect(await fetchIcs(` WebCal://${link} `)).toBe(ICS)
    expect(calls.map(({ url }) => url)).toEqual([SECRET_URL, SECRET_URL, SECRET_URL])
    expect(await messageOf(fetchIcs('webcal://localhost/feed.ics'))).toBe(PRIVATE_CALENDAR_ADDRESS_MESSAGE)
  })

  test('refuses another scheme, and a redirect to webcal', async () => {
    const { http } = scripted({
      'https://calendar.example.org/feed': { location: 'webcal://calendar.example.org/other', status: 302 },
    })
    const fetchIcs = createFetchIcs({ allowPrivate: true, http })
    const refused = 'The calendar URL must use http or https'

    expect(await messageOf(fetchIcs('ftp://calendar.example.org/feed.ics'))).toBe(refused)
    expect(await messageOf(fetchIcs('https://calendar.example.org/feed'))).toBe(refused)
  })

  test('refuses a redirect to another scheme', async () => {
    const { http } = scripted({
      'https://calendar.example.org/feed': { location: 'file:///etc/passwd', status: 302 },
    })
    const fetchIcs = createFetchIcs({ allowPrivate: true, http })
    expect(await messageOf(fetchIcs('https://calendar.example.org/feed'))).toBe(
      'The calendar URL must use http or https',
    )
  })

  test('gives up on a redirect loop', async () => {
    const { calls, http } = scripted({
      'https://calendar.example.org/a': { location: 'https://calendar.example.org/a', status: 302 },
    })
    const fetchIcs = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })
    expect(await messageOf(fetchIcs('https://calendar.example.org/a'))).toBe(
      'Failed to fetch ICS: more than 5 redirects',
    )
    expect(calls).toHaveLength(6)
  })

  test('with private addresses allowed, fetches them without the guard or the pinned agents', async () => {
    const { calls, http } = scripted({ 'http://localhost:8080/cal.ics': { data: ICS, status: 200 } })
    const fetchIcs = createFetchIcs({
      allowPrivate: true,
      assertPublic: async () => {
        throw new Error('the guard must not run')
      },
      http,
    })
    expect(await fetchIcs('http://localhost:8080/cal.ics')).toBe(ICS)
    expect(calls[0].config.httpAgent).toBeUndefined()
    expect(calls[0].config.httpsAgent).toBeUndefined()
    expect(calls[0].config.proxy).toBeUndefined()
  })

  test('rejects a URL that is not http(s), allowed or not', async () => {
    const { http } = scripted({})
    expect(await messageOf(createFetchIcs({ allowPrivate: true, http })('ftp://example.org/cal.ics'))).toBe(
      'The calendar URL must use http or https',
    )
    expect(await messageOf(createFetchIcs({ allowPrivate: false, http })('not a url'))).toBe(
      'The calendar URL is not a valid URL',
    )
  })

  test('an error status is reported without the URL and its secret token', async () => {
    const config = { headers: new AxiosHeaders(), url: SECRET_URL }
    const failing: IcsHttp = async () => {
      throw new AxiosError(
        `Request failed for ${SECRET_URL}`,
        'ERR_BAD_REQUEST',
        config,
        {},
        {
          config,
          data: '',
          headers: {},
          status: 404,
          statusText: 'Not Found',
        },
      )
    }
    const message = await messageOf(
      createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http: failing })(SECRET_URL),
    )
    expect(message).toBe('Failed to fetch ICS: 404 Not Found')
  })

  test('an error status keeps the status, so a refusal can be told apart', async () => {
    const config = { headers: new AxiosHeaders(), url: SECRET_URL }
    const failing: IcsHttp = async () => {
      throw new AxiosError(
        'Request failed',
        'ERR_BAD_REQUEST',
        config,
        {},
        {
          config,
          data: '',
          headers: {},
          status: 401,
          statusText: 'Unauthorized',
        },
      )
    }
    const error = await createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http: failing })(
      SECRET_URL,
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(IcsFetchError)
    expect(error).toMatchObject({
      message:
        'The calendar refused the request (401 Unauthorized). It wants a user name and password, or its address is no longer valid.',
      status: 401,
    })
  })

  test('a network failure is reported by its code, without the URL', async () => {
    const failing: IcsHttp = async () => {
      throw new AxiosError(`connect ECONNREFUSED ${SECRET_URL}`, 'ECONNREFUSED')
    }
    const message = await messageOf(
      createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http: failing })(SECRET_URL),
    )
    expect(message).toBe('Failed to fetch ICS (ECONNREFUSED)')
  })

  test('a host that resolves to a private address at connect time names the admin setting', async () => {
    const failing: IcsHttp = async () => {
      throw new AxiosError('Refusing to connect to a private address', 'private_address')
    }
    const message = await messageOf(
      createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http: failing })(SECRET_URL),
    )
    expect(message).toBe(PRIVATE_CALENDAR_ADDRESS_MESSAGE)
  })
})

describe('createFetchIcs with a user name and password', () => {
  const credentials = { password: 's3cret', username: 'alice' }
  const header = basicAuthorization(credentials)
  const feed = 'https://cloud.example.org/home.ics'
  const sent = (calls: { url: string; config: AxiosRequestConfig }[]) =>
    calls.map(({ config, url }) => [url, config.headers?.Authorization])

  test('sends them to the calendar, and nothing without them', async () => {
    const { calls, http } = scripted({ [feed]: { data: ICS, status: 200 } })
    const fetchIcs = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })
    expect(await fetchIcs(feed, credentials)).toBe(ICS)
    await fetchIcs(feed.replace('https:', 'webcal:'), credentials)
    await fetchIcs(feed)
    expect(sent(calls)).toEqual([
      [feed, header],
      [feed, header],
      [feed, undefined],
    ])
    expect(calls[2].config.headers).not.toHaveProperty('Authorization')
  })

  test('keeps them on a redirect within the origin, and off any other origin', async () => {
    const { calls, http } = scripted({
      [feed]: { location: '/v2/home.ics', status: 302 },
      'https://cloud.example.org/v2/home.ics': { location: 'https://cloud.example.org:8443/a', status: 302 },
      'https://cloud.example.org:8443/a': { location: 'https://cdn.example.net/b', status: 302 },
      'https://cdn.example.net/b': { data: ICS, status: 200 },
    })
    await createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })(feed, credentials)
    expect(sent(calls)).toEqual([
      [feed, header],
      ['https://cloud.example.org/v2/home.ics', header],
      ['https://cloud.example.org:8443/a', undefined],
      ['https://cdn.example.net/b', undefined],
    ])
  })

  test.each([false, true])(
    'a redirect from https to http loses them (allowPrivate %s)',
    async (allowPrivate) => {
      const insecure = feed.replace('https:', 'http:')
      const { calls, http } = scripted({
        [feed]: { location: insecure, status: 302 },
        [insecure]: { data: ICS, status: 200 },
      })
      await createFetchIcs({ allowPrivate, assertPublic: publicOnly, http })(feed, credentials)
      expect(sent(calls)).toEqual([
        [feed, header],
        [insecure, undefined],
      ])
    },
  )

  test('sends them over http only where private addresses are allowed', async () => {
    const lan = 'http://nextcloud.lan/home.ics'
    const { calls, http } = scripted({ [lan]: { data: ICS, status: 200 } })
    const strict = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })
    expect(await messageOf(strict(lan, credentials))).toBe(INSECURE_CREDENTIALS_MESSAGE)
    expect(await messageOf(strict('http://alice:s3cret@nextcloud.lan/home.ics'))).toBe(
      INSECURE_CREDENTIALS_MESSAGE,
    )
    expect(calls).toEqual([])

    expect(await createFetchIcs({ allowPrivate: true, http })(lan, credentials)).toBe(ICS)
    expect(sent(calls)).toEqual([[lan, header]])
  })

  test('userinfo in the URL is used as the credentials, given ones win, and it is never requested', async () => {
    const { calls, http } = scripted({ [feed]: { data: ICS, status: 200 } })
    const fetchIcs = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })
    await fetchIcs('https://alice:s3cret@cloud.example.org/home.ics')
    await fetchIcs('webcal://alice:s3cret@cloud.example.org/home.ics')
    await fetchIcs('https://bob:other@cloud.example.org/home.ics', credentials)
    expect(sent(calls)).toEqual([
      [feed, header],
      [feed, header],
      [feed, header],
    ])
  })

  test('userinfo in a redirect is dropped, not used', async () => {
    const { calls, http } = scripted({
      [feed]: { location: 'https://eve:planted@cdn.example.net/b', status: 302 },
      'https://cdn.example.net/b': { data: ICS, status: 200 },
    })
    await createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http })(feed)
    expect(sent(calls)).toEqual([
      [feed, undefined],
      ['https://cdn.example.net/b', undefined],
    ])
  })

  test.each([
    [401, 'Unauthorized', REFUSED_401],
    [
      403,
      'Forbidden',
      'The calendar refused the request (403 Forbidden). Check its user name and password; Nextcloud wants an app password.',
    ],
    [500, 'Server Error', 'Failed to fetch ICS: 500 Server Error'],
  ])('a %i carries neither the credentials nor the request', async (status, statusText, message) => {
    const failing: IcsHttp = async (url, config) => {
      const internal = { ...config, headers: new AxiosHeaders({ Authorization: header }), url }
      throw new AxiosError(
        `Request to ${url} with ${header}`,
        'ERR',
        internal,
        {},
        {
          config: internal,
          data: '',
          headers: {},
          status,
          statusText,
        },
      )
    }
    const fetchIcs = createFetchIcs({ allowPrivate: false, assertPublic: publicOnly, http: failing })
    const error = await fetchIcs(feed, credentials).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(IcsFetchError)
    expect(error).toMatchObject({ message, status })
    expect(inspect(error, { depth: 10 })).not.toMatch(/alice|s3cret|Basic |cloud\.example\.org/)
  })

  test('a redirect that does not parse is reported without it', async () => {
    const { http } = scripted({ [feed]: { location: 'https://alice:s3cret@:bad', status: 302 } })
    const error = await createFetchIcs({ allowPrivate: true, http })(feed, credentials).catch(
      (caught: unknown) => caught,
    )
    expect((error as Error).message).toBe('Failed to fetch ICS: 302 with an invalid Location')
    expect(inspect(error, { depth: 10 })).not.toMatch(/s3cret/)
  })
})

describe('calendarAllowsPrivateAddresses', () => {
  test('only the literal true opts in', () => {
    expect(calendarAllowsPrivateAddresses({})).toBe(false)
    expect(calendarAllowsPrivateAddresses({ CALENDAR_ALLOW_PRIVATE_ADDRESSES: '1' })).toBe(false)
    expect(calendarAllowsPrivateAddresses({ CALENDAR_ALLOW_PRIVATE_ADDRESSES: 'true' })).toBe(true)
  })
})

describe('webcalAsHttps', () => {
  test('rewrites only the scheme, and only webcal and webcals', () => {
    expect(webcalAsHttps('webcal://p01-caldav.icloud.com/published/2/abc?x=webcal://y')).toBe(
      'https://p01-caldav.icloud.com/published/2/abc?x=webcal://y',
    )
    expect(webcalAsHttps('webcals://example.org/a.ics')).toBe('https://example.org/a.ics')
    expect(webcalAsHttps('http://example.org/a.ics')).toBe('http://example.org/a.ics')
    expect(webcalAsHttps('webcalendar://example.org/a.ics')).toBe('webcalendar://example.org/a.ics')
  })
})
