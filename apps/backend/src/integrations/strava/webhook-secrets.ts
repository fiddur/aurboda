import { createHmac } from 'node:crypto'

const derive = (sessionSecret: string, purpose: string): string =>
  createHmac('sha256', sessionSecret).update(purpose).digest('base64url')

export const stravaWebhookPathToken = (sessionSecret: string): string =>
  derive(sessionSecret, 'strava-webhook-path')

export const stravaWebhookVerifyToken = (sessionSecret: string): string =>
  derive(sessionSecret, 'strava-webhook-verify')

/** The callback registered with Strava. It carries the secret, so it is never logged. */
export const stravaWebhookCallbackUrl = (apiBaseUrl: string, sessionSecret: string): string =>
  `${apiBaseUrl}/webhooks/strava/${stravaWebhookPathToken(sessionSecret)}`
