/**
 * Unit tests for the SSRF guard. Uses literal IPs, fake lookups and a local server, so no DNS
 * lookup happens.
 */
import type { AddressInfo, LookupFunction } from 'node:net'

import axios, { type InternalAxiosRequestConfig } from 'axios'
import http from 'node:http'
import https from 'node:https'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  assertPublicUrl,
  createPublicOnlyLookup,
  createSafeFetch,
  isTransientFetchError,
  MAX_RESPONSE_BYTES,
  publicOnlyAgents,
  SafeFetchError,
} from './safe-fetch.ts'

describe('assertPublicUrl', () => {
  test('rejects loopback / private / link-local / reserved targets', async () => {
    const blocked = [
      'http://127.0.0.1/x',
      'http://10.1.2.3/x',
      'http://172.16.0.1/x',
      'http://192.168.1.1/x',
      'http://169.254.169.254/latest/meta-data', // cloud metadata
      'http://100.64.0.1/x', // CGNAT
      'http://0.0.0.0/x',
      'http://[::1]/x',
      'http://[fe80::1]/x',
      'http://[fd00::1]/x',
      'http://[::ffff:127.0.0.1]/x', // IPv4-mapped loopback
      'http://[::7f00:1]/x', // IPv4-compatible loopback (::127.0.0.1)
      'http://[64:ff9b::1]/x', // NAT64
    ]
    for (const url of blocked) {
      await expect(assertPublicUrl(url), url).rejects.toThrow()
    }
  })

  test('rejects non-http(s) protocols', async () => {
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow()
    await expect(assertPublicUrl('ftp://example.com')).rejects.toThrow()
    await expect(assertPublicUrl('not a url')).rejects.toThrow()
  })

  test('allows public literal IPs', async () => {
    await expect(assertPublicUrl('https://8.8.8.8/x')).resolves.toBeUndefined()
    await expect(assertPublicUrl('http://1.1.1.1/x')).resolves.toBeUndefined()
  })

  test('refusals carry a code, so callers need not match on the message', async () => {
    const codeOf = async (url: string): Promise<string | undefined> => {
      try {
        await assertPublicUrl(url)
        return undefined
      } catch (error) {
        return error instanceof SafeFetchError ? error.code : `not-a-SafeFetchError: ${String(error)}`
      }
    }
    expect(await codeOf('not a url')).toBe('invalid_url')
    expect(await codeOf('ftp://example.com')).toBe('unsupported_scheme')
    expect(await codeOf('http://127.0.0.1/x')).toBe('private_address')
  })
})

describe('createPublicOnlyLookup', () => {
  type Resolved = string | { address: string; family: number }[]

  const resolve = (resolved: Resolved, failure: NodeJS.ErrnoException | null = null) =>
    new Promise<{ error: NodeJS.ErrnoException | null; address: Resolved }>((done) => {
      const lookup = createPublicOnlyLookup((_hostname, _options, callback) =>
        callback(failure, resolved, typeof resolved === 'string' ? 4 : undefined),
      )
      lookup('ha.example.org', {}, (error, address) => done({ address, error }))
    })

  test('passes a public address through', async () => {
    expect(await resolve('93.184.216.34')).toEqual({ address: '93.184.216.34', error: null })
  })

  test('refuses a private address', async () => {
    const { error } = await resolve('10.0.0.5')
    expect(error).toBeInstanceOf(SafeFetchError)
    expect(error?.code).toBe('private_address')
  })

  test('refuses the whole answer when any of several addresses is private', async () => {
    const { error } = await resolve([
      { address: '93.184.216.34', family: 4 },
      { address: '::1', family: 6 },
    ])
    expect(error?.code).toBe('private_address')
  })

  test('refuses an empty answer', async () => {
    expect((await resolve([])).error?.code).toBe('private_address')
  })

  test('passes a resolver failure through', async () => {
    const failure = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
    expect((await resolve('', failure)).error).toBe(failure)
  })
})

describe('createSafeFetch', () => {
  const passes = async () => {}

  describe('against a local server', () => {
    let server: http.Server
    let requests: string[]
    let port: number

    beforeEach(async () => {
      requests = []
      server = http.createServer((req, res) => {
        requests.push(`${req.method} ${req.url}`)
        if (req.url === '/moved') res.writeHead(302, { Location: '/target' })
        res.end('ok')
      })
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
      port = (server.address() as AddressInfo).port
    })

    afterEach(() => new Promise((done) => server.close(done)))

    const loopbackLookup: LookupFunction = (_hostname, options, callback) =>
      options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4)

    const fetchWith = (lookup: LookupFunction) =>
      createSafeFetch({
        agents: { httpAgent: new http.Agent({ lookup }), httpsAgent: new https.Agent({ lookup }) },
        assertPublic: passes,
      })

    const rebound = fetchWith(createPublicOnlyLookup(loopbackLookup))
    const unguarded = fetchWith(loopbackLookup)

    test.each([
      ['get', (url: string) => rebound.get(url)],
      ['post', (url: string) => rebound.post(url, { a: 1 })],
      ['delete', (url: string) => rebound.delete(url, { a: 1 })],
    ])('%s refuses a name that turns private after the check, before connecting', async (_name, send) => {
      const error = await send(`http://rebind.test:${port}/`).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(SafeFetchError)
      expect(error).toMatchObject({ code: 'private_address' })
      expect(isTransientFetchError(error)).toBe(false)
      expect(requests).toEqual([])
    })

    test('the same name reaches the server when its lookup does not refuse', async () => {
      expect((await unguarded.get(`http://rebind.test:${port}/`)).data).toBe('ok')
      expect(requests).toEqual(['GET /'])
    })

    test('a redirect is an error, not followed', async () => {
      await expect(unguarded.get(`http://rebind.test:${port}/moved`)).rejects.toMatchObject({
        response: { status: 302 },
      })
      expect(requests).toEqual(['GET /moved'])
    })
  })

  describe('the request config', () => {
    const recording = (assertPublic?: (url: string) => Promise<void>) => {
      const sent: InternalAxiosRequestConfig[] = []
      const client = axios.create({
        adapter: async (config) => {
          sent.push(config)
          return { config, data: null, headers: {}, status: 200, statusText: 'OK' }
        },
      })
      return { fetch: createSafeFetch({ assertPublic, http: client }), sent }
    }

    const relaxed = {
      headers: { Accept: 'application/json' },
      httpAgent: new http.Agent(),
      httpsAgent: new https.Agent(),
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      maxRedirects: 5,
      proxy: { host: 'proxy.test', port: 3128 },
      timeout: 1234,
    }

    test('pins the agents, bypasses a proxy and keeps the caps, whatever the caller passes', async () => {
      const { fetch, sent } = recording(passes)
      await fetch.get('https://peer.example/a', relaxed)
      await fetch.post('https://peer.example/b', { b: 1 }, relaxed)
      await fetch.delete('https://peer.example/c', { c: 1 }, relaxed)

      expect(sent.map(({ data, method, url }) => ({ data, method, url }))).toEqual([
        { data: undefined, method: 'get', url: 'https://peer.example/a' },
        { data: '{"b":1}', method: 'post', url: 'https://peer.example/b' },
        { data: '{"c":1}', method: 'delete', url: 'https://peer.example/c' },
      ])
      for (const config of sent) {
        expect(config.httpAgent).toBe(publicOnlyAgents.httpAgent)
        expect(config.httpsAgent).toBe(publicOnlyAgents.httpsAgent)
        expect(config).toMatchObject({
          maxBodyLength: MAX_RESPONSE_BYTES,
          maxContentLength: MAX_RESPONSE_BYTES,
          maxRedirects: 0,
          proxy: false,
          timeout: 1234,
        })
        expect(config.headers.get('Accept')).toBe('application/json')
      }
    })

    test('a refused URL sends nothing', async () => {
      const { fetch, sent } = recording()
      await expect(fetch.get('http://127.0.0.1/')).rejects.toMatchObject({ code: 'private_address' })
      expect(sent).toEqual([])
    })
  })
})
