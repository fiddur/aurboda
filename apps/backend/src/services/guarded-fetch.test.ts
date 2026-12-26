import type { LookupFunction } from 'node:net'

import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createGuardedFetch, isUnreadableAnswer } from './guarded-fetch.ts'
import { SafeFetchError } from './safe-fetch.ts'

let server: Server
let origin = ''
let endlessClosed = () => {}

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Two': ['a', 'b'] })
      return res.end(JSON.stringify({ hello: 'world' }))
    }
    if (req.url === '/echo' && req.method === 'POST') {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ body, type: req.headers['content-type'] }))
      })
      return
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/json' })
      return res.end()
    }
    if (req.url === '/big') {
      res.writeHead(200)
      return res.end('x'.repeat(2000))
    }
    if (req.url === '/endless') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      const timer = setInterval(() => res.write('y'.repeat(400)), 1)
      res.on('close', () => {
        clearInterval(timer)
        endlessClosed()
      })
      return
    }
    if (req.url === '/odd') {
      res.writeHead(999, 'Request denied')
      return res.end('no')
    }
    if (req.url === '/odd-endless') {
      res.writeHead(999, 'Request denied')
      const timer = setInterval(() => res.write('y'.repeat(400)), 1)
      res.on('close', () => clearInterval(timer))
      return
    }
    if (req.url === '/slow') {
      res.writeHead(200)
      res.write('partial')
      return
    }
    if (req.url === '/empty') {
      res.writeHead(204)
      return res.end()
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  origin = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('createGuardedFetch in insecure (test) mode', () => {
  const fetch = () => createGuardedFetch({ allowInsecure: true, maxBytes: 1000, timeoutMs: 300 })

  test('GETs a JSON body and its headers', async () => {
    const response = await fetch()(`${origin}/json`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('x-two')).toBe('a, b')
    expect(await response.json()).toEqual({ hello: 'world' })
  })

  test('POSTs a URLSearchParams body with the given headers', async () => {
    const response = await fetch()(`${origin}/echo`, {
      body: new URLSearchParams({ a: '1', b: 'two' }),
      headers: new Headers({ 'content-type': 'application/x-www-form-urlencoded' }),
      method: 'POST',
    })
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ body: 'a=1&b=two', type: 'application/x-www-form-urlencoded' })
  })

  test('returns a redirect as it is, without following it', async () => {
    const response = await fetch()(`${origin}/redirect`)
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/json')
  })

  test('answers a 204 with a null body', async () => {
    const response = await fetch()(`${origin}/empty`)
    expect(response.status).toBe(204)
    expect(response.body).toBeNull()
  })

  test('rejects a body over the cap', async () => {
    await expect(fetch()(`${origin}/big`)).rejects.toThrow(/larger than 1000 bytes/)
  })

  test('with truncate, resolves with the first bytes of a body over the cap and ends the request', async () => {
    const closed = new Promise<void>((resolve) => (endlessClosed = resolve))
    const truncating = createGuardedFetch({
      allowInsecure: true,
      maxBytes: 1000,
      timeoutMs: 3000,
      truncate: true,
    })
    const response = await truncating(`${origin}/endless`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html')
    expect(await response.text()).toBe('y'.repeat(1000))
    await closed
    expect(await (await truncating(`${origin}/json`)).json()).toEqual({ hello: 'world' })
  })

  test('rejects an answer with a status outside what a Response can hold', async () => {
    const error = await fetch()(`${origin}/odd`).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(isUnreadableAnswer(error)).toBe(true)
    expect(isUnreadableAnswer(new Error('other'))).toBe(false)
    expect((await fetch()(`${origin}/json`)).status).toBe(200)
  })

  test('with truncate, rejects such an answer when its body goes over the cap', async () => {
    const truncating = createGuardedFetch({
      allowInsecure: true,
      maxBytes: 1000,
      timeoutMs: 3000,
      truncate: true,
    })
    const error = await truncating(`${origin}/odd-endless`).catch((caught: unknown) => caught)
    expect(isUnreadableAnswer(error)).toBe(true)
  })

  test('rejects a response that takes too long', async () => {
    await expect(fetch()(`${origin}/slow`)).rejects.toThrow(/timed out/)
  })

  test('rejects when the signal aborts', async () => {
    const controller = new AbortController()
    const pending = fetch()(`${origin}/slow`, { signal: controller.signal })
    controller.abort(new Error('stop'))
    await expect(pending).rejects.toThrow('stop')
  })
})

describe('createGuardedFetch in strict mode', () => {
  const lookupTo =
    (address: string): LookupFunction =>
    (_hostname, options, callback) => {
      if (options.all) {
        const all = callback as (e: null, a: { address: string; family: number }[]) => void
        return all(null, [{ address, family: 4 }])
      }
      return (callback as (e: null, a: string, f: number) => void)(null, address, 4)
    }

  test('refuses a name that resolves to a private address, at connect time', async () => {
    const fetch = createGuardedFetch({ lookup: lookupTo('10.0.0.5') })
    await expect(fetch('https://issuer.example/x')).rejects.toMatchObject({ code: 'private_address' })
  })

  test('refuses http', async () => {
    const fetch = createGuardedFetch({ lookup: lookupTo('93.184.216.34') })
    await expect(fetch('http://issuer.example/x')).rejects.toMatchObject({ code: 'unsupported_scheme' })
  })

  test('refuses a literal private address', async () => {
    const fetch = createGuardedFetch()
    await expect(fetch('https://127.0.0.1/')).rejects.toBeInstanceOf(SafeFetchError)
    await expect(fetch('https://[::1]/')).rejects.toMatchObject({ code: 'private_address' })
  })

  test('refuses a URL with credentials', async () => {
    const fetch = createGuardedFetch({ lookup: lookupTo('93.184.216.34') })
    await expect(fetch('https://user:pass@issuer.example/')).rejects.toMatchObject({ code: 'invalid_url' })
  })

  test('refuses what is not a URL', async () => {
    await expect(createGuardedFetch()('not a url')).rejects.toMatchObject({ code: 'invalid_url' })
  })
})
