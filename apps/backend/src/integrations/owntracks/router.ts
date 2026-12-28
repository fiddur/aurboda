import type { AccountReadOnlyResponse, BaseResponse, OwnTracksResponse } from '@aurboda/api-spec'
import type { Request, Response } from 'express'

import type { FailedLogins } from '../../api/rate-limit-middleware.ts'
import type { ReadOnlyRefusal } from '../../services/account-gate.ts'

import { sendTooManyRequests } from '../../api/rate-limit-middleware.ts'
import { isInvalidPasswordError } from '../../db/index.ts'
import { type ApiTokenAuth, type ApiTokenRefusal, isApiToken } from '../../services/api-tokens.ts'
import { tooManyFailedLoginsMessage } from '../../services/rate-limit.ts'
import { isSignInAccount, type SignInAccountDeps } from '../../services/sign-in-account.ts'
import { type TypedRouter, typedRouter } from '../../typed-router.ts'

export interface OwnTracksDeps extends SignInAccountDeps {
  /** The one `POST /login` uses, so a password guessed at either draws on the same budget. */
  failedLogins: Pick<FailedLogins, 'begin'>
  loginToUserDb: (user: string, password: string) => Promise<void>
  authorizeApiToken: ApiTokenAuth['authorize']
  insertPlace: (
    user: string,
    place: {
      externalId: string
      lat: number
      lon: number
      name: string
      radius: number
      source: 'owntracks'
    },
  ) => Promise<void>
  insertLocation: (
    user: string,
    location: {
      accuracy?: number
      altitude?: number
      lat: number
      lon: number
      regions?: string[]
      source: 'owntracks'
      time: Date
      velocity?: number
    },
  ) => Promise<void>
  onLocationInserted?: (user: string, time: Date) => void
  /** The 402 body for a read-only account (plan expired past the grace period), which stores nothing new. */
  readOnlyRefusal?: (user: string) => Promise<ReadOnlyRefusal | null>
}

/**
 * An empty username or password counts as invalid: `pg` treats an empty
 * password as unset and falls back to PGPASSWORD from the environment, so
 * passing one down would authenticate as the service role instead of failing.
 */
export function parseBasicAuth(
  authHeader: string | undefined,
): { username: string; password: string } | undefined {
  if (!authHeader?.toLowerCase().startsWith('basic ')) {
    return undefined
  }

  try {
    const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf-8')
    const colonIndex = decoded.indexOf(':')
    if (colonIndex === -1) return undefined

    const username = decoded.slice(0, colonIndex)
    const password = decoded.slice(colonIndex + 1)
    if (!username || !password) return undefined

    return { password, username }
  } catch {
    return undefined
  }
}

type CredentialsVerdict = 'accepted' | 'invalid' | ApiTokenRefusal

/** Throws on anything but a verdict, such as an unreachable database. */
const checkPassword = async (
  deps: Pick<OwnTracksDeps, 'loginToUserDb' | keyof SignInAccountDeps>,
  user: string,
  password: string,
): Promise<CredentialsVerdict> => {
  if (!(await isSignInAccount(user, deps))) return 'invalid'
  try {
    await deps.loginToUserDb(user, password)
    return 'accepted'
  } catch (error) {
    if (isInvalidPasswordError(error)) return 'invalid'
    throw error
  }
}

/** Someone else's token is invalid whatever its state, so nothing about it is told. */
const checkToken = async (
  deps: Pick<OwnTracksDeps, 'authorizeApiToken'>,
  user: string,
  token: string,
): Promise<CredentialsVerdict> => {
  const verdict = await deps.authorizeApiToken(token, 'source:owntracks', user)
  if (verdict.outcome === 'refused') return verdict
  return verdict.outcome === 'accepted' && verdict.user === user ? 'accepted' : 'invalid'
}

interface Throttled {
  outcome: 'throttled'
  retry_after_seconds: number
}

const checkPasswordWithinLimit = async (
  deps: OwnTracksDeps,
  req: Request,
  user: string,
  password: string,
): Promise<CredentialsVerdict | Throttled> => {
  const attempt = deps.failedLogins.begin(req, user)
  if (!attempt.allowed) return { outcome: 'throttled', retry_after_seconds: attempt.retry_after_seconds }
  try {
    const verdict = await checkPassword(deps, user, password)
    if (verdict === 'accepted') attempt.succeeded()
    return verdict
  } catch (error) {
    attempt.inconclusive()
    throw error
  }
}

/**
 * A token stays out of the limit on failed sign-ins: its 256 random bits cannot be guessed, while a phone sending
 * one every few minutes, working or not, would draw out the wait for its owner's password.
 */
const checkCredentials = async (
  deps: OwnTracksDeps,
  req: Request,
  user: string,
  password: string,
): Promise<CredentialsVerdict | Throttled | 'failed'> => {
  try {
    return isApiToken(password)
      ? await checkToken(deps, user, password)
      : await checkPasswordWithinLimit(deps, req, user, password)
  } catch (error) {
    console.error('OwnTracks error:', error)
    return 'failed'
  }
}

const REFUSALS = {
  failed: { message: 'Internal server error', status: 500 },
  invalid: { message: 'Invalid credentials', status: 401 },
}

const sendRefusal = (
  res: Response<BaseResponse>,
  verdict: 'failed' | 'invalid' | ApiTokenRefusal | Throttled,
): void => {
  if (typeof verdict === 'object' && verdict.outcome === 'throttled') {
    const wait = verdict.retry_after_seconds
    return sendTooManyRequests(res, wait, tooManyFailedLoginsMessage(wait))
  }
  const { message, status } = typeof verdict === 'string' ? REFUSALS[verdict] : verdict
  if (status === 401) res.set('WWW-Authenticate', 'Basic realm="OwnTracks"')
  res.status(status).json({ error: message, success: false })
}

export function createOwnTracksRouter(deps: OwnTracksDeps): TypedRouter {
  const router = typedRouter()

  router.post<Record<string, never>, AccountReadOnlyResponse | BaseResponse | OwnTracksResponse>(
    '/',
    async (req, res) => {
      const credentials = parseBasicAuth(req.headers.authorization)
      if (!credentials) {
        res
          .status(401)
          .set('WWW-Authenticate', 'Basic realm="OwnTracks"')
          .json({ error: 'Unauthorized', success: false })
        return
      }

      // Usernames are lowercase, and a phone keyboard capitalises the first letter of a field.
      const user = credentials.username.toLowerCase()
      const verdict = await checkCredentials(deps, req, user, credentials.password)
      if (verdict !== 'accepted') return sendRefusal(res, verdict)

      try {
        const refusal = await deps.readOnlyRefusal?.(user)
        if (refusal) {
          res.status(402).json({ ...refusal, success: false })
          return
        }

        const { _type: type } = req.body

        if (type === 'status') {
          // Status messages are informational, no storage needed
        } else if (type === 'waypoint') {
          const { lat, lon, desc, rad, rid } = req.body
          await deps.insertPlace(user, {
            externalId: rid,
            lat,
            lon,
            name: desc,
            radius: rad,
            source: 'owntracks',
          })
        } else if (type === 'location') {
          const { lat, lon, tst, inregions, acc, alt, vel } = req.body
          const time = new Date(tst * 1000)
          await deps.insertLocation(user, {
            accuracy: acc,
            altitude: alt,
            lat,
            lon,
            regions: inregions,
            source: 'owntracks',
            time,
            velocity: vel,
          })
          deps.onLocationInserted?.(user, time)
        }

        res.json([])
      } catch (error) {
        console.error('OwnTracks error:', error)
        res.status(500).json({ error: 'Internal server error', success: false })
      }
    },
  )

  return router
}
