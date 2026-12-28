import type { Express, Request, RequestHandler, Response } from 'express'

import { isIP, isIPv4, SocketAddress } from 'node:net'

import type { BearerAuth } from '../services/bearer-user.ts'

import { httpError } from '../http-error.ts'
import { requestTokenNeed } from '../services/bearer-user.ts'
import {
  createFailureBackoff,
  createSignupBudget,
  createTokenBucketLimiter,
  RATE_LIMITS,
  type SignupBudget,
  type TokenBucketLimiter,
  tooManyRequestsMessage,
} from '../services/rate-limit.ts'
import { isBlockedAddress } from '../services/safe-fetch.ts'

/** Express's `trust proxy`: `loopback` trusts the bundled nginx alone. */
export const DEFAULT_TRUST_PROXY = 'loopback'

/** `TRUST_PROXY` takes Express's `trust proxy` forms: a hop count, or addresses, subnets and `loopback`/`uniquelocal`. */
export const trustProxySetting = (value: string | undefined): string | number => {
  const trimmed = value?.trim()
  if (!trimmed) return DEFAULT_TRUST_PROXY
  return /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed
}

const withoutIpv4Mapping = (ip: string) => ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '')

export const isPublicAddress = (ip: string): boolean => !isBlockedAddress(withoutIpv4Mapping(ip))

/**
 * What per-IP limits count an address as: an IPv4 address itself, however it is written, and an IPv6
 * address by its /64, which is one customer line.
 */
export const rateLimitKey = (ip: string): string => {
  const address = ip.split('%')[0]
  if (isIP(address) !== 6) return ip
  const canonical = withoutIpv4Mapping(new SocketAddress({ address, family: 'ipv6' }).address)
  if (isIPv4(canonical)) return canonical
  const [head, tail = []] = canonical.split('::').map((part) => part.split(':').filter(Boolean))
  const zeros = Array<string>(8 - head.length - tail.length).fill('0')
  const network = [...head, ...zeros, ...tail].slice(0, 4).map((group) => group.padStart(4, '0'))
  return `${network.join(':')}::/64`
}

/**
 * The client's {@link rateLimitKey} for per-IP limits, or undefined to skip them. A private
 * address means the request came from the LAN, or through a proxy in front of
 * nginx that `trust proxy` does not cover; limiting that address would put
 * every visitor in one bucket, so the IP limits stand aside and say so once.
 */
export const createClientIp = (warn: (message: string) => void) => {
  let warned = false
  return (req: Request): string | undefined => {
    const ip = req.ip
    if (ip && isPublicAddress(ip)) return rateLimitKey(ip)
    const forwarded = req.get('x-forwarded-for')
    if (!warned && forwarded?.split(',').some((hop) => isPublicAddress(hop.trim()))) {
      warned = true
      warn(
        `⚠️ Requests arrive through a proxy at ${ip} that the backend does not trust, so per-IP rate limits are off. ` +
          'Set TRUST_PROXY (see docs/docker.md, "Behind your own proxy").',
      )
    }
    return undefined
  }
}

export const sendTooManyRequests = (res: Response, retryAfterSeconds: number, error: string) => {
  res.set('Retry-After', String(retryAfterSeconds))
  res.status(429).json({ error, success: false })
}

type Refuse = (res: Response, retryAfterSeconds: number) => void

const refuseTooManyRequests: Refuse = (res, retryAfterSeconds) =>
  sendTooManyRequests(res, retryAfterSeconds, tooManyRequestsMessage(retryAfterSeconds))

/** The Health Bridge app's protocol shape for a 429, not Aurboda's. */
export const refusePairingRateLimited: Refuse = (res, retryAfterSeconds) => {
  res.set('Retry-After', String(retryAfterSeconds))
  res.status(429).json({ error: 'pairing_rate_limited' })
}

export const limitBy =
  (
    limiter: TokenBucketLimiter,
    keyOf: (req: Request) => string | undefined | Promise<string | undefined>,
    refuse: Refuse = refuseTooManyRequests,
  ): RequestHandler =>
  (req, res, next) => {
    const decide = (key: string | undefined) => {
      if (key === undefined) return next()
      const decision = limiter.take(key)
      if (decision.allowed) return next()
      refuse(res, decision.retry_after_seconds)
    }
    const key = keyOf(req)
    if (key instanceof Promise) {
      key.then(decide, (err: unknown) => {
        console.error('Could not tell whose request this is, to rate-limit it:', err)
        next(httpError(503, 'Service unavailable'))
      })
      return
    }
    decide(key)
  }

export type LoginAttempt =
  | { allowed: false; retry_after_seconds: number }
  | {
      allowed: true
      /** The password was right: clears the username's failures and takes back this attempt's. */
      succeeded: () => void
      /** No verdict on the password (the database was unreachable): takes back this attempt's failure. */
      inconclusive: () => void
    }

/**
 * Failed password logins, counted per client IP and per username; the longer
 * wait of the two applies. `begin` books the attempt as a failure before the
 * password is checked, synchronously, so guesses sent together cannot all read
 * "no wait" while the first is still awaiting Postgres; an attempt that turns
 * out not to be a failure is taken back. A rejected password needs no call.
 */
export interface FailedLogins {
  begin: (req: Request, username: string) => LoginAttempt
  /** Forgets the username's failures, after its password was reset. */
  clear: (username: string) => void
}

export interface RateLimits {
  appRequests: RequestHandler
  authRequests: RequestHandler
  healthBridgeRedeems: RequestHandler
  oauthRegistrations: RequestHandler
  signups: RequestHandler
  signupBudget: SignupBudget
  publicIcons: RequestHandler
  publicReads: RequestHandler
  uploads: RequestHandler
  failedLogins: FailedLogins
}

export interface RateLimitsDeps {
  now: () => number
  clientIp: (req: Request) => string | undefined
  /** The account a request's bearer token names, without the auth middleware's checks. */
  accountOf: (req: Request) => string | undefined | Promise<string | undefined>
  uploadLimiter: TokenBucketLimiter
}

export const createRateLimits = ({ now, clientIp, accountOf, uploadLimiter }: RateLimitsDeps): RateLimits => {
  const failuresByIp = createFailureBackoff(RATE_LIMITS.failed_logins_by_ip, now)
  const failuresByUsername = createFailureBackoff(RATE_LIMITS.failed_logins_by_username, now)
  const usernameKey = (username: string) => String(username).trim().toLowerCase()

  return {
    appRequests: limitBy(createTokenBucketLimiter(RATE_LIMITS.app_requests, now), clientIp),
    authRequests: limitBy(createTokenBucketLimiter(RATE_LIMITS.auth_requests, now), clientIp),
    failedLogins: {
      begin: (req, username) => {
        const ip = clientIp(req)
        const user = usernameKey(username)
        const wait = Math.max(
          ip ? failuresByIp.retryAfterSeconds(ip) : 0,
          failuresByUsername.retryAfterSeconds(user),
        )
        if (wait > 0) return { allowed: false, retry_after_seconds: wait }
        if (ip) failuresByIp.recordFailure(ip)
        failuresByUsername.recordFailure(user)
        return {
          allowed: true,
          inconclusive: () => {
            if (ip) failuresByIp.undoFailure(ip)
            failuresByUsername.undoFailure(user)
          },
          succeeded: () => {
            if (ip) failuresByIp.undoFailure(ip)
            failuresByUsername.reset(user)
          },
        }
      },
      clear: (username) => failuresByUsername.reset(usernameKey(username)),
    },
    healthBridgeRedeems: limitBy(
      createTokenBucketLimiter(RATE_LIMITS.health_bridge_redeems, now),
      clientIp,
      refusePairingRateLimited,
    ),
    oauthRegistrations: limitBy(createTokenBucketLimiter(RATE_LIMITS.oauth_registrations, now), clientIp),
    publicIcons: limitBy(createTokenBucketLimiter(RATE_LIMITS.public_icons, now), clientIp),
    publicReads: limitBy(createTokenBucketLimiter(RATE_LIMITS.public_reads, now), clientIp),
    signupBudget: createSignupBudget(now),
    signups: limitBy(createTokenBucketLimiter(RATE_LIMITS.signups, now), clientIp),
    uploads: limitBy(uploadLimiter, accountOf),
  }
}

/** A token the auth middleware will refuse names nobody here, so it cannot spend its owner's budget. */
export const bearerAccount =
  (bearerAuth: Pick<BearerAuth, 'check'>) =>
  async (req: Request): Promise<string | undefined> => {
    if (typeof req.headers.authorization !== 'string') return undefined
    const verdict = await bearerAuth.check(req, requestTokenNeed(req))
    return verdict.outcome === 'accepted' ? verdict.user : undefined
  }

/**
 * Every limited path in one place, mounted ahead of the routes they guard.
 * Authenticated API traffic other than uploads and connected apps' (the Android app's sync and
 * notification polling among it) is deliberately absent, and so are the
 * federation inboxes, which signatures gate and remote servers retry.
 */
export const mountRateLimits = (httpd: Express, limits: RateLimits) => {
  httpd.post(
    [
      '/login',
      '/account/email/verify',
      '/account/recovery/request',
      '/account/recovery/complete',
      '/token',
      '/register',
      '/v1/apps',
      '/oauth/token',
      '/oauth/revoke',
      '/webauthn/auth/options',
      '/webauthn/auth/verify',
      '/webauthn/signup/options',
      '/auth/oidc/:provider/start',
      '/auth/oidc/discover',
      '/auth/login/next',
      '/auth/oidc/exchange',
      '/account/oidc/link/complete',
    ],
    limits.authRequests,
  )
  httpd.post(['/register', '/v1/apps'], limits.oauthRegistrations)
  httpd.get(['/auth/oidc/callback', '/auth/oidc/signup-info'], limits.authRequests)
  httpd.post(['/signup', '/webauthn/signup/verify', '/auth/oidc/signup'], limits.signups)
  httpd.post('/health-bridge/v1/pairing/redeem', limits.healthBridgeRedeems)
  // One route each: `requestTokenNeed` reads the template of the route, which a list of paths does not have.
  httpd.post('/profile/avatar', limits.uploads)
  httpd.post('/challenges/:id/banner', limits.uploads)
  httpd.post('/feed/images', limits.uploads)
  httpd.post('/notes/:id/attachments', limits.uploads)
  httpd.post('/uploads', limits.uploads)
  httpd.post('/icons', limits.uploads)
  httpd.use(['/public', '/u', '/oembed'], limits.publicReads)
  httpd.get('/icons/:user/:id', limits.publicIcons)
  httpd.get(['/v1/statuses/:id', '/v1/statuses/:id/context', '/v2/instance'], limits.publicReads)
  httpd.get('/v1/accounts/verify_credentials', limits.appRequests)
  httpd.post('/v1/statuses', limits.appRequests)
  httpd.put('/v1/statuses/:id', limits.appRequests)
  httpd.delete('/v1/statuses/:id', limits.appRequests)
  httpd.get('/challenge-data/:username/:token', limits.publicReads)
  httpd.put('/uploads/:user/:token', limits.publicReads)
  httpd.post('/uploads/:user/:token', limits.publicReads)
}
