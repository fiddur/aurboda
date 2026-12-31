import axios, { AxiosError, AxiosHeaders, type AxiosResponse, CanceledError } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createServerReach,
  FIRST_PROBE_MS,
  isUnreachable,
  PROBE_EVERY_MS,
  probeStatus,
  reportAnswers,
  type ServerReach,
  unlessUnreachable,
} from './server-reach'

vi.mock('../config', () => ({ API_URL: 'http://api.test' }))

const HTML = '<html>Bad gateway</html>'
const API_JSON = { error: 'Home Assistant did not answer', success: false }

const response = (status: number, data: unknown): AxiosResponse => ({
  config: { headers: new AxiosHeaders() },
  data,
  headers: {},
  status,
  statusText: '',
})
const answered = (status: number, data: unknown) =>
  new AxiosError('Request failed', 'ERR', undefined, undefined, response(status, data))
const noAnswer = () => new AxiosError('Network Error', 'ERR_NETWORK')

describe('isUnreachable', () => {
  it.each<[string, unknown]>([
    ['a request without an answer', noAnswer()],
    ['a timeout', new AxiosError('timeout of 5000ms exceeded', 'ECONNABORTED')],
    ['fetch without an answer', new TypeError('Failed to fetch')],
    ['fetch without an answer, in Safari', new TypeError('Load failed')],
    ['fetch without an answer, in Firefox', new TypeError('NetworkError when attempting to fetch resource.')],
    ['a 502 page of the proxy', answered(502, HTML)],
    ['an empty 503', answered(503, '')],
    ['a 504 page', answered(504, HTML)],
    ['an error that says so further down', new Error('Could not load', { cause: noAnswer() })],
    ['one two levels down', new Error('a', { cause: new Error('b', { cause: answered(502, HTML) }) })],
  ])('is so for %s', (_case, error) => {
    expect(isUnreachable(error)).toBe(true)
  })

  it.each<[string, unknown]>([
    ['a 502 of the server itself', answered(502, API_JSON)],
    ['a 401', answered(401, API_JSON)],
    ['a 404', answered(404, HTML)],
    ['a 500', answered(500, HTML)],
    ['a cancelled request', new CanceledError()],
    ['an aborted fetch', new DOMException('Aborted', 'AbortError')],
    ['a mistake in the code', new TypeError("Cannot read properties of undefined (reading 'x')")],
    ['an error about an answer', new Error('Not found', { cause: answered(404, API_JSON) })],
    ['nothing', undefined],
  ])('is not so for %s', (_case, error) => {
    expect(isUnreachable(error)).toBe(false)
  })
})

describe('unlessUnreachable', () => {
  it('lets an answer be made up for, and an outage through', async () => {
    const error = noAnswer()
    await expect(Promise.reject(answered(500, HTML)).catch(unlessUnreachable([]))).resolves.toEqual([])
    await expect(Promise.reject(error).catch(unlessUnreachable([]))).rejects.toBe(error)
  })
})

const setup = (answers = false) => {
  const state = { answers, visible: true }
  const probe = vi.fn(async () => state.answers)
  const back = vi.fn()
  const reach = createServerReach({
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    probe,
    setTimer: (callback, ms) => setTimeout(callback, ms),
    visible: () => state.visible,
  })
  reach.onBack(back)
  return { back, probe, reach, state }
}

describe('createServerReach', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('starts reachable, and asks nothing by itself', async () => {
    const { probe, reach } = setup()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reach.reachable.value).toBe(true)
    expect(probe).not.toHaveBeenCalled()
  })

  it('is lost once a probe gets no answer, looks soon and then now and again, and says when it is back', async () => {
    const { back, probe, reach, state } = setup()
    expect(await reach.check()).toBe(false)
    expect(reach.reachable.value).toBe(false)
    await vi.advanceTimersByTimeAsync(FIRST_PROBE_MS)
    expect(probe).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(PROBE_EVERY_MS - 1)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(back).not.toHaveBeenCalled()
    state.answers = true
    await vi.advanceTimersByTimeAsync(1)
    expect(reach.reachable.value).toBe(true)
    expect(back).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(10 * PROBE_EVERY_MS)
    expect(probe).toHaveBeenCalledTimes(3)
  })

  it('stays reachable when the probe is answered', async () => {
    const { back, reach } = setup(true)
    expect(await reach.check()).toBe(true)
    expect(reach.reachable.value).toBe(true)
    expect(back).not.toHaveBeenCalled()
  })

  it('is back with any answer, and then asks no more', async () => {
    const { back, probe, reach } = setup()
    await reach.check()
    reach.answered()
    expect(reach.reachable.value).toBe(true)
    expect(back).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(probe).toHaveBeenCalledOnce()
  })

  it('believes an answer that came while the probe was still waiting', async () => {
    const { reach } = setup()
    const check = reach.check()
    reach.answered()
    expect(await check).toBe(true)
    expect(reach.reachable.value).toBe(true)
  })

  it('has one probe at a time', async () => {
    const { probe, reach } = setup()
    await Promise.all([reach.check(), reach.check()])
    expect(probe).toHaveBeenCalledOnce()
  })

  it('does not ask while the page is hidden, and asks on once it is looked at', async () => {
    const { probe, reach, state } = setup()
    await reach.check()
    state.visible = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(probe).toHaveBeenCalledOnce()
    state.visible = true
    await reach.check()
    await vi.advanceTimersByTimeAsync(PROBE_EVERY_MS)
    expect(probe).toHaveBeenCalledTimes(3)
  })

  it('no longer tells who stopped listening', async () => {
    const { reach } = setup()
    const listener = vi.fn()
    reach.onBack(listener)()
    await reach.check()
    reach.answered()
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('probeStatus', () => {
  afterEach(() => void vi.unstubAllGlobals())

  it.each<[string, () => Promise<Response>, boolean]>([
    ['an answer', async () => Response.json({ success: true }), true],
    ['an error of the server', async () => new Response(HTML, { status: 500 }), true],
    ['its own 503', async () => Response.json(API_JSON, { status: 503 }), true],
    ['the 502 of a proxy', async () => new Response(HTML, { status: 502 }), false],
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch')), false],
  ])('takes %s as such', async (_case, fetch, expected) => {
    const fetched = vi.fn(fetch)
    vi.stubGlobal('fetch', fetched)
    expect(await probeStatus('http://api.test/status')).toBe(expected)
    expect(fetched).toHaveBeenCalledWith(
      'http://api.test/status',
      expect.not.objectContaining({ headers: expect.anything() }),
    )
  })
})

describe('reportAnswers', () => {
  const withAdapter = (answer: () => Promise<AxiosResponse>, reachable = true) => {
    const reach = {
      answered: vi.fn(),
      check: vi.fn(async () => false),
      onBack: vi.fn(),
      reachable: { value: reachable },
    }
    const client = axios.create({ adapter: answer })
    reportAnswers(client, reach as unknown as ServerReach)
    return { client, reach }
  }

  it.each<[string, () => Promise<AxiosResponse>]>([
    ['an answer', async () => response(200, {})],
    ['an error of the server', () => Promise.reject(answered(500, HTML))],
    ['a 401', () => Promise.reject(answered(401, API_JSON))],
  ])('reports %s', async (_case, answer) => {
    const { client, reach } = withAdapter(answer)
    await client.get('/x').catch(() => undefined)
    expect(reach.answered).toHaveBeenCalledOnce()
    expect(reach.check).not.toHaveBeenCalled()
  })

  it.each<[string, () => Promise<AxiosResponse>]>([
    ['no answer', () => Promise.reject(noAnswer())],
    ['the 502 page of a proxy', () => Promise.reject(answered(502, HTML))],
    ['such a page to a request that takes any status', async () => response(502, HTML)],
  ])('has the server looked for after %s, and passes it on', async (_case, answer) => {
    const { client, reach } = withAdapter(answer)
    await client.get('/x').catch((error: unknown) => expect(isUnreachable(error)).toBe(true))
    expect(reach.check).toHaveBeenCalledOnce()
    expect(reach.answered).not.toHaveBeenCalled()
  })

  it('leaves the looking to the timer once the server is known to be away', async () => {
    const { client, reach } = withAdapter(() => Promise.reject(noAnswer()), false)
    await client.get('/x').catch(() => undefined)
    expect(reach.check).not.toHaveBeenCalled()
  })

  it('says nothing about a cancelled request', async () => {
    const { client, reach } = withAdapter(() => Promise.reject(new CanceledError()))
    await client.get('/x').catch(() => undefined)
    expect(reach.check).not.toHaveBeenCalled()
    expect(reach.answered).not.toHaveBeenCalled()
  })
})
