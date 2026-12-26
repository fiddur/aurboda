import dnsCallback from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net, { type LookupFunction } from 'node:net'

import { createPublicOnlyLookup, isBlockedAddress, SafeFetchError } from './safe-fetch.ts'

export interface GuardedFetchInit {
  method?: string
  headers?: Record<string, string> | Headers
  body?: string | URLSearchParams | Uint8Array | ArrayBuffer | null
  signal?: AbortSignal | null
}

export type GuardedFetch = (url: string | URL, init?: GuardedFetchInit) => Promise<Response>

export interface GuardedFetchOptions {
  /** Tests only: allows http and private addresses, for a fake server on 127.0.0.1. */
  allowInsecure?: boolean
  lookup?: LookupFunction
  timeoutMs?: number
  maxBytes?: number
  /** A response over `maxBytes` resolves with its first `maxBytes` bytes instead of failing. */
  truncate?: boolean
}

export const GUARDED_FETCH_TIMEOUT_MS = 5000
export const GUARDED_FETCH_MAX_BYTES = 512_000

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

const UNREADABLE_ANSWER = 'ERR_UNREADABLE_ANSWER'

/** The server answered, with a status line or headers outside what HTTP allows (`999`, say). */
export const isUnreadableAnswer = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === UNREADABLE_ANSWER

const parseTarget = (raw: string | URL, allowInsecure: boolean): URL => {
  let url: URL
  try {
    url = new URL(String(raw))
  } catch {
    throw new SafeFetchError('Invalid URL', 'invalid_url')
  }
  if (url.protocol !== 'https:' && !(allowInsecure && url.protocol === 'http:')) {
    throw new SafeFetchError('Only https URLs are allowed', 'unsupported_scheme')
  }
  if (url.username !== '' || url.password !== '') {
    throw new SafeFetchError('A URL with credentials is not allowed', 'invalid_url')
  }
  const host = url.hostname.replaceAll(/^\[|\]$/g, '')
  if (!allowInsecure && net.isIP(host) !== 0 && isBlockedAddress(host)) {
    throw new SafeFetchError(
      `Refusing to fetch a private/loopback/reserved address (${host})`,
      'private_address',
    )
  }
  return url
}

const headerRecord = (headers: GuardedFetchInit['headers']): Record<string, string> => {
  if (!headers) return {}
  if (headers instanceof Headers) return Object.fromEntries(headers.entries())
  return { ...headers }
}

const bodyBuffer = (body: GuardedFetchInit['body']): Buffer | undefined => {
  if (body === undefined || body === null) return undefined
  if (typeof body === 'string') return Buffer.from(body)
  if (body instanceof URLSearchParams) return Buffer.from(body.toString())
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
}

const responseHeaders = (raw: http.IncomingHttpHeaders): Headers => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one)
  }
  return headers
}

/**
 * A fetch for URLs an untrusted party chose: https only, no credentials in the URL, no private,
 * loopback, link-local or reserved address (checked on the address actually connected to, so a
 * DNS answer that changes between check and connect cannot slip through), no redirect followed,
 * the whole response within `timeoutMs` and `maxBytes` (or cut at `maxBytes`, with `truncate`).
 */
export const createGuardedFetch = ({
  allowInsecure = false,
  lookup = dnsCallback.lookup,
  timeoutMs = GUARDED_FETCH_TIMEOUT_MS,
  maxBytes = GUARDED_FETCH_MAX_BYTES,
  truncate = false,
}: GuardedFetchOptions = {}): GuardedFetch => {
  const publicLookup = createPublicOnlyLookup(lookup)

  return (rawUrl, init = {}) => {
    let url: URL
    try {
      url = parseTarget(rawUrl, allowInsecure)
    } catch (error) {
      return Promise.reject(error)
    }
    const body = bodyBuffer(init.body)
    const headers = headerRecord(init.headers)
    if (body && !Object.keys(headers).some((name) => name.toLowerCase() === 'content-length')) {
      headers['content-length'] = String(body.byteLength)
    }
    const transport = url.protocol === 'http:' ? http : https

    return new Promise<Response>((resolve, reject) => {
      let settled = false
      const fail = (error: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        init.signal?.removeEventListener('abort', onAbort)
        request.destroy()
        reject(error)
      }
      const onAbort = () => fail(init.signal?.reason ?? new Error('The request was aborted'))
      const timer = setTimeout(
        () => fail(new Error(`The request to ${url.host} timed out after ${timeoutMs} ms`)),
        timeoutMs,
      )

      const request = transport.request(
        url,
        {
          agent: false,
          headers,
          method: init.method ?? 'GET',
          ...(allowInsecure ? {} : { lookup: publicLookup }),
        },
        (response) => {
          const chunks: Buffer[] = []
          let received = 0
          const finish = () => {
            if (settled) return
            const status = response.statusCode ?? 0
            let answer: Response
            // `Response` throws on a status outside 200-599 or a status text or header it cannot
            // hold, and a throw in a listener is an uncaught exception, which exits the process.
            try {
              answer = new Response(NULL_BODY_STATUSES.has(status) ? null : Buffer.concat(chunks), {
                headers: responseHeaders(response.headers),
                status,
                statusText: response.statusMessage,
              })
            } catch {
              fail(
                Object.assign(new Error(`${url.host} answered with status ${status}, which cannot be read`), {
                  code: UNREADABLE_ANSWER,
                }),
              )
              return
            }
            settled = true
            clearTimeout(timer)
            init.signal?.removeEventListener('abort', onAbort)
            resolve(answer)
          }
          response.on('data', (chunk: Buffer) => {
            if (settled) return
            const room = maxBytes - received
            received += chunk.byteLength
            if (received <= maxBytes) {
              chunks.push(chunk)
              return
            }
            if (!truncate) {
              fail(new Error(`The response from ${url.host} is larger than ${maxBytes} bytes`))
              return
            }
            chunks.push(chunk.subarray(0, room))
            finish()
            request.destroy()
          })
          response.on('error', fail)
          response.on('end', finish)
        },
      )
      request.on('error', fail)
      if (init.signal?.aborted) return onAbort()
      init.signal?.addEventListener('abort', onAbort, { once: true })
      request.end(body)
    })
  }
}
