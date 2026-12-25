/**
 * Strava allows exactly one webhook subscription per application.
 */

import axios, { isAxiosError } from 'axios'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const STRAVA_SUBSCRIPTIONS_URL = 'https://www.strava.com/api/v3/push_subscriptions'
const PROBE_ATTEMPTS = 10
const PROBE_RETRY_MS = 30_000
const PROBE_TIMEOUT_MS = 10_000

export interface StravaWebhookManagerDeps {
  clientId: string
  clientSecret: string
  callbackUrl: string
  verifyToken: string
  /** Whether the callback URL already reaches a server that answers Strava's validation. */
  probe?: (callbackUrl: string, verifyToken: string) => Promise<boolean>
  wait?: (ms: number) => Promise<void>
}

export interface StravaWebhookSubscription {
  id: number
  callback_url: string
  created_at: string
  updated_at: string
}

/** The validation request Strava makes before it accepts a callback, made to ourselves. */
export const probeStravaCallback = async (callbackUrl: string, verifyToken: string): Promise<boolean> => {
  const challenge = randomUUID()
  try {
    const response = await axios.get<Record<string, unknown>>(callbackUrl, {
      maxRedirects: 0,
      params: { 'hub.challenge': challenge, 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken },
      timeout: PROBE_TIMEOUT_MS,
    })
    return response.status === 200 && response.data?.['hub.challenge'] === challenge
  } catch {
    return false
  }
}

const unrefWait = (ms: number): Promise<void> => delay(ms, undefined, { ref: false })

export const createStravaWebhookManager = (deps: StravaWebhookManagerDeps) => {
  const { probe = probeStravaCallback, wait = unrefWait } = deps
  let currentId: number | undefined

  /**
   * On a deploy the old process still takes the traffic for a while, and Strava's validation of the
   * new URL has to reach this one. Gives up waiting after the last attempt: an instance may not be
   * able to reach its own public URL.
   */
  const waitUntilReachable = async (): Promise<void> => {
    for (let attempt = 1; attempt <= PROBE_ATTEMPTS; attempt++) {
      if (await probe(deps.callbackUrl, deps.verifyToken)) return
      if (attempt < PROBE_ATTEMPTS) await wait(PROBE_RETRY_MS)
    }
    console.warn('⚠️ Strava webhook: the new callback URL did not answer, changing the subscription anyway')
  }

  return {
    /** The subscription delivering to `callbackUrl`, once `ensureSubscription` found or created it. */
    subscriptionId: (): number | undefined => currentId,

    async getSubscription(): Promise<StravaWebhookSubscription | null> {
      try {
        const response = await axios.get<StravaWebhookSubscription[]>(STRAVA_SUBSCRIPTIONS_URL, {
          params: {
            client_id: deps.clientId,
            client_secret: deps.clientSecret,
          },
        })
        return response.data.length > 0 ? response.data[0] : null
      } catch {
        return null
      }
    },

    /**
     * Strava will send a GET to callbackUrl with hub.challenge to verify.
     */
    async createSubscription(): Promise<StravaWebhookSubscription> {
      const response = await axios.post<StravaWebhookSubscription>(STRAVA_SUBSCRIPTIONS_URL, {
        callback_url: deps.callbackUrl,
        client_id: deps.clientId,
        client_secret: deps.clientSecret,
        verify_token: deps.verifyToken,
      })
      return response.data
    },

    async deleteSubscription(subscriptionId: number): Promise<void> {
      await axios.delete(`${STRAVA_SUBSCRIPTIONS_URL}/${subscriptionId}`, {
        params: {
          client_id: deps.clientId,
          client_secret: deps.clientSecret,
        },
      })
    },

    async ensureSubscription(): Promise<void> {
      const existing = await this.getSubscription()
      if (existing) {
        if (existing.callback_url === deps.callbackUrl) {
          currentId = existing.id
          console.info('🏃 Strava webhook subscription already exists')
          return
        }
        console.info('🏃 Strava webhook URL changed, recreating the subscription')
        await waitUntilReachable()
        await this.deleteSubscription(existing.id)
      }

      try {
        currentId = (await this.createSubscription()).id
        console.info('🏃 Strava webhook subscription created')
      } catch (error) {
        const detail =
          isAxiosError(error) && error.response?.data
            ? JSON.stringify(error.response.data)
            : error instanceof Error
              ? error.message
              : String(error)
        console.warn('⚠️ Failed to create Strava webhook subscription:', detail)
      }
    },
  }
}
