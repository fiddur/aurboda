import type { AccountReadOnlyResponse, BaseResponse, OwnTracksResponse } from '@aurboda/api-spec'

import type { ReadOnlyRefusal } from '../../services/account-gate.ts'

import { isInvalidPasswordError } from '../../db/index.ts'
import { isApiToken } from '../../services/api-tokens.ts'
import { type TypedRouter, typedRouter } from '../../typed-router.ts'

export interface OwnTracksDeps {
  loginToUserDb: (user: string, password: string) => Promise<void>
  /** The owner of a named API token, or null for an unknown or revoked one. */
  resolveApiToken: (token: string) => Promise<string | null>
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

      const { username: user, password } = credentials
      const refuseCredentials = () => {
        res
          .status(401)
          .set('WWW-Authenticate', 'Basic realm="OwnTracks"')
          .json({ error: 'Invalid credentials', success: false })
      }

      try {
        if (isApiToken(password)) {
          if ((await deps.resolveApiToken(password)) !== user) return refuseCredentials()
        } else {
          await deps.loginToUserDb(user, password)
        }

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
        if (isInvalidPasswordError(error)) return refuseCredentials()
        console.error('OwnTracks error:', error)
        res.status(500).json({ error: 'Internal server error', success: false })
      }
    },
  )

  return router
}
