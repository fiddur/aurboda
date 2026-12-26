import type * as SentryNode from '@sentry/node'

import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { CentralDb } from './central-db.ts'

import { initSentry, scrubBreadcrumb, scrubEvent, Sentry } from './sentry.ts'

vi.mock('@sentry/node', () => ({
  httpIntegration: vi.fn((options: unknown) => ({ name: 'Http', options })),
  init: vi.fn(),
}))

const makeCentralDb = (dsn: string | null) =>
  ({
    getServerSetting: vi.fn().mockResolvedValue(dsn),
  }) as unknown as CentralDb

describe('initSentry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns false and does not call Sentry.init when DSN is unset', async () => {
    const enabled = await initSentry(makeCentralDb(null))
    expect(enabled).toBe(false)
    expect(Sentry.init).not.toHaveBeenCalled()
  })

  test('returns false on empty-string DSN', async () => {
    const enabled = await initSentry(makeCentralDb(''))
    expect(enabled).toBe(false)
    expect(Sentry.init).not.toHaveBeenCalled()
  })

  test('returns true and initializes Sentry with the configured DSN', async () => {
    const dsn = 'https://abc@o1.ingest.sentry.io/2'
    const enabled = await initSentry(makeCentralDb(dsn))
    expect(enabled).toBe(true)
    expect(Sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        beforeBreadcrumb: scrubBreadcrumb,
        beforeSend: scrubEvent,
        dsn,
        integrations: expect.any(Function),
        sendDefaultPii: false,
      }),
    )
  })

  test('drops the process-handler integrations so crashes are not reported twice', async () => {
    // api.ts installs its own unhandledRejection/uncaughtException handlers that
    // capture and flush. Sentry's own integrations stop *exiting* once another
    // listener exists, but keep capturing — two events per crash.
    //
    // Run against the SDK's real defaults, not a hand-built list: the regression
    // worth catching is an integration being renamed on a @sentry/node bump,
    // which would leave the filter matching nothing and every crash reported
    // twice again. A list built from the same literals as the implementation
    // would stay green through that.
    const actual = await vi.importActual<typeof SentryNode>('@sentry/node')
    const defaults = actual.getDefaultIntegrations({})
    const defaultNames = defaults.map((i) => i.name)
    expect(defaultNames).toContain('OnUncaughtException')
    expect(defaultNames).toContain('OnUnhandledRejection')

    await initSentry(makeCentralDb('https://abc@o1.ingest.sentry.io/2'))

    const filter = vi.mocked(Sentry.init).mock.calls[0]![0]!.integrations
    if (typeof filter !== 'function') throw new Error('expected an integrations filter function')

    const keptNames = filter(defaults).map((i) => i.name)
    expect(keptNames).not.toContain('OnUncaughtException')
    expect(keptNames).not.toContain('OnUnhandledRejection')
    expect(keptNames).toHaveLength(defaults.length - 2)
  })

  test('replaces the http integration with one that does not buffer request bodies', async () => {
    const actual = await vi.importActual<typeof SentryNode>('@sentry/node')
    const defaults = actual.getDefaultIntegrations({})
    expect(defaults.filter((i) => i.name === 'Http')).toHaveLength(1)

    await initSentry(makeCentralDb('https://abc@o1.ingest.sentry.io/2'))

    const filter = vi.mocked(Sentry.init).mock.calls[0]![0]!.integrations
    if (typeof filter !== 'function') throw new Error('expected an integrations filter function')
    expect(filter(defaults).filter((i) => i.name === 'Http')).toEqual([
      { name: 'Http', options: { maxIncomingRequestBodySize: 'none' } },
    ])
  })
})

describe('scrubEvent', () => {
  test('keeps only the allowed headers, whatever their case', () => {
    const event = scrubEvent({
      request: {
        headers: {
          Accept: '*/*',
          Authorization: 'Bearer secret',
          'content-length': '12',
          'Content-Type': 'application/json',
          COOKIE: 'a=secret',
          HOST: 'aurboda.test',
          'User-Agent': 'curl',
          'X-Forwarded-For': '192.0.2.1',
        },
      },
      type: undefined,
    })
    expect(event.request).toEqual({
      headers: {
        Accept: '*/*',
        'content-length': '12',
        'Content-Type': 'application/json',
        HOST: 'aurboda.test',
        'User-Agent': 'curl',
      },
    })
  })

  test('drops cookies, body and query string, and leaves the method and the path', () => {
    const event = scrubEvent({
      request: {
        cookies: { session: 'secret' },
        data: '{"password":"secret"}',
        method: 'POST',
        query_string: 'token=secret',
        url: 'https://aurboda.test/api/x?token=secret#secret',
      },
      type: undefined,
    })
    expect(event).toEqual({
      request: { method: 'POST', url: 'https://aurboda.test/api/x' },
      type: undefined,
    })
  })

  test('leaves a URL without a query as it is', () => {
    const request = { url: 'https://aurboda.test/api/x' }
    expect(scrubEvent({ request, type: undefined }).request).toEqual(request)
  })

  test('leaves the rest of an event without a request as it is', () => {
    const event = { exception: { values: [{ type: 'Error', value: 'boom' }] }, level: 'error' as const }
    expect(scrubEvent({ ...event, type: undefined })).toEqual({ ...event, type: undefined })
  })

  test('keeps only the id and the username of a user', () => {
    const user = { email: 'a@b.test', id: '1', ip_address: '192.0.2.1', username: 'alice' }
    expect(scrubEvent({ type: undefined, user }).user).toEqual({ id: '1', username: 'alice' })
  })

  test('drops a user with neither', () => {
    expect(scrubEvent({ type: undefined, user: { ip_address: '192.0.2.1' } })).toEqual({ type: undefined })
  })

  test('does not change the event it is given', () => {
    const event = { request: { headers: { authorization: 'secret' } }, type: undefined }
    scrubEvent(event)
    expect(event.request.headers).toEqual({ authorization: 'secret' })
  })
})

describe('scrubBreadcrumb', () => {
  test('cuts the query and the fragment off the URLs', () => {
    const breadcrumb = scrubBreadcrumb({
      category: 'http',
      data: {
        'http.fragment': '#secret',
        'http.method': 'GET',
        'http.query': '?key=secret',
        'http.url': 'https://www.rescuetime.com/anapi/data?key=secret',
        status_code: 200,
        url: 'https://www.rescuetime.com/anapi/data#secret',
      },
      type: 'http',
    })
    expect(breadcrumb).toEqual({
      category: 'http',
      data: {
        'http.method': 'GET',
        'http.url': 'https://www.rescuetime.com/anapi/data',
        status_code: 200,
        url: 'https://www.rescuetime.com/anapi/data',
      },
      type: 'http',
    })
  })

  test('leaves a URL without a query as it is', () => {
    const breadcrumb = { data: { url: 'https://example.test/a' } }
    expect(scrubBreadcrumb(breadcrumb)).toEqual(breadcrumb)
  })

  test('leaves a breadcrumb without data as it is', () => {
    const breadcrumb = { category: 'console', message: 'hello' }
    expect(scrubBreadcrumb(breadcrumb)).toEqual(breadcrumb)
  })
})
