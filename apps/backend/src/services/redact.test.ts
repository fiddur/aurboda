import { describe, expect, it } from 'vitest'

import { redactSecret, redactSecrets } from './redact.ts'

describe('redactSecret', () => {
  it('removes the raw, JSON-escaped and URL-encoded forms of the secret', () => {
    const secret = 'a"b\\c d&e'
    const message = `raw=${secret} json=${JSON.stringify(secret)} url=${encodeURIComponent(secret)}`
    const out = redactSecret(message, secret)
    expect(out).not.toContain(secret)
    expect(out).not.toContain(JSON.stringify(secret).slice(1, -1))
    expect(out).not.toContain(encodeURIComponent(secret))
    expect(out).toContain('[REDACTED]')
  })

  it('leaves the message alone for an empty secret', () => {
    expect(redactSecret('nothing to see', '')).toBe('nothing to see')
  })
})

describe('redactSecrets', () => {
  it('redacts every secret and skips empty ones', () => {
    expect(redactSecrets('id=s3cret code=abc', ['s3cret', '', 'abc'])).toBe('id=[REDACTED] code=[REDACTED]')
  })
})
