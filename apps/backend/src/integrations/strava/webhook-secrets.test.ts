import { describe, expect, test } from 'vitest'

import {
  stravaWebhookCallbackUrl,
  stravaWebhookPathToken,
  stravaWebhookVerifyToken,
} from './webhook-secrets.ts'

const SECRET = 'fake-session-secret'

describe('Strava webhook secrets', () => {
  test('are stable per session secret and differ from each other', () => {
    expect(stravaWebhookPathToken(SECRET)).toBe(stravaWebhookPathToken(SECRET))
    expect(stravaWebhookVerifyToken(SECRET)).toBe(stravaWebhookVerifyToken(SECRET))
    expect(stravaWebhookPathToken(SECRET)).not.toBe(stravaWebhookVerifyToken(SECRET))
    expect(stravaWebhookPathToken('another-secret')).not.toBe(stravaWebhookPathToken(SECRET))
    expect(stravaWebhookVerifyToken('another-secret')).not.toBe(stravaWebhookVerifyToken(SECRET))
  })

  test('are URL-safe and carry no part of the session secret', () => {
    for (const token of [stravaWebhookPathToken(SECRET), stravaWebhookVerifyToken(SECRET)]) {
      expect(token).toMatch(/^[\w-]{43}$/)
      expect(token).not.toContain(SECRET.slice(0, 4))
    }
  })

  test('the callback URL ends in the path token', () => {
    expect(stravaWebhookCallbackUrl('https://api.example.test/api', SECRET)).toBe(
      `https://api.example.test/api/webhooks/strava/${stravaWebhookPathToken(SECRET)}`,
    )
  })
})
