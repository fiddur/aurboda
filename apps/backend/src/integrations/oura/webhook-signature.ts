import type { IncomingMessage } from 'node:http'

import { json, type RequestHandler } from 'express'
import { createHmac, timingSafeEqual } from 'node:crypto'

/** How far `x-oura-timestamp` may be from now before a signed event is refused as a replay. */
export const OURA_SIGNATURE_TOLERANCE_SEC = 15 * 60

const rawBodies = new WeakMap<IncomingMessage, Buffer>()

/**
 * Parses the JSON body and keeps its exact bytes, which the signature covers. Only a UTF-8 body's
 * bytes are kept, so any other charset is refused as unsigned: the parser would read those bytes
 * as other JSON than the signature check does, and in UTF-7 a captured event can be rewritten to
 * name another user while its UTF-8 reading still matches the signature.
 */
export const ouraWebhookBodyParser = (): RequestHandler =>
  json({
    verify: (req, _res, buf, encoding) => {
      if (encoding === 'utf-8') rawBodies.set(req, Buffer.from(buf))
    },
  })

export const rawBodyOf = (req: IncomingMessage): Buffer | undefined => rawBodies.get(req)

const timestampSeconds = (value: string): number | null => {
  if (!/^\d+$/.test(value)) return null
  const n = Number(value)
  return n > 1e12 ? n / 1000 : n
}

const hmacHex = (secret: string, timestamp: string, payload: Buffer | string): string =>
  createHmac('sha256', secret).update(timestamp).update(payload).digest('hex')

const sameHex = (expected: string, given: string): boolean => {
  const a = Buffer.from(expected.toLowerCase())
  const b = Buffer.from(given.toLowerCase())
  return a.length === b.length && timingSafeEqual(a, b)
}

const reserialized = (raw: Buffer): string | null => {
  try {
    return JSON.stringify(JSON.parse(raw.toString('utf8')))
  } catch {
    return null
  }
}

export type OuraSignatureCheck = 'valid' | 'invalid' | 'stale'

export interface OuraSignatureInput {
  clientSecret: string
  signature: string
  timestamp: string
  rawBody: Buffer | undefined
  nowMs: number
  toleranceSec?: number
}

/**
 * Oura signs `timestamp + body` with HMAC-SHA256 under the app's client secret, as uppercase hex.
 * Its documented example re-serializes the parsed body, so a body Oura sent with other
 * whitespace than `JSON.stringify` writes is checked in both forms. Without the raw body the
 * signature cannot be checked, and the event is refused.
 */
export const checkOuraSignature = ({
  clientSecret,
  nowMs,
  rawBody,
  signature,
  timestamp,
  toleranceSec = OURA_SIGNATURE_TOLERANCE_SEC,
}: OuraSignatureInput): OuraSignatureCheck => {
  const sentAt = timestampSeconds(timestamp)
  if (sentAt === null || !clientSecret || !rawBody) return 'invalid'
  const valid = [rawBody, reserialized(rawBody)].some(
    (payload) => payload !== null && sameHex(hmacHex(clientSecret, timestamp, payload), signature),
  )
  if (!valid) return 'invalid'
  return Math.abs(nowMs / 1000 - sentAt) > toleranceSec ? 'stale' : 'valid'
}
