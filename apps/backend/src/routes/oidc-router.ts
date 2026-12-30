import type { Request } from 'express'

import {
  type BaseResponse,
  type LoginNextBody,
  loginNextBodySchema,
  type LoginNextResponse,
  type OidcDiscoverBody,
  oidcDiscoverBodySchema,
  type OidcDiscoverResponse,
  type OidcExchangeBody,
  oidcExchangeBodySchema,
  type OidcLinkCompleteBody,
  oidcLinkCompleteBodySchema,
  type OidcLinkStartBody,
  oidcLinkStartBodySchema,
  type OidcLinksResponse,
  type OidcLoginResponse,
  type OidcPublicProvidersResponse,
  type OidcSignupBody,
  oidcSignupBodySchema,
  type OidcSignupInfoQuery,
  oidcSignupInfoQuerySchema,
  type OidcSignupInfoResponse,
  type OidcStartBody,
  oidcStartBodySchema,
  type OidcStartResponse,
} from '@aurboda/api-spec'

import type { LoginNext } from '../services/login-next.ts'
import type { OidcDiscovery } from '../services/oidc-discovery.ts'
import type { OidcService } from '../services/oidc.ts'
import type { WaysIn } from '../services/ways-in.ts'

import { sendTooManyRequests } from '../api/rate-limit-middleware.ts'
import { sessionOnly } from '../api/session-only.ts'
import { askingToken } from '../services/bearer-user.ts'
import { tooManyRequestsMessage } from '../services/rate-limit.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

const EXPIRED_CODE_ERROR = 'This sign-in has expired or was used already; start again'

export interface OidcRouterDeps {
  discovery: Pick<OidcDiscovery, 'discover'>
  loginNext: LoginNext
  /** Keys the per-address limit of outgoing lookups; undefined leaves it aside. */
  clientIp: (req: Request) => string | undefined
  waysIn: Pick<WaysIn, 'changeSignedIn'>
}

/**
 * Sign-in through OpenID Connect providers, mounted at the root. The `/auth/oidc/*` routes are
 * public (rate-limited by `mountRateLimits`); `/account/oidc/*` need a session. Sign-in and linking
 * run through browser redirects, from the web or the Android app, so there is no MCP twin; nor for
 * `/auth/oidc/discover` and `/auth/login/next`, which only lead to one or to `POST /login`.
 */
export const createOidcRouter = (
  authMiddleware: AnyMiddleware,
  oidc: OidcService,
  { discovery, loginNext, clientIp, waysIn }: OidcRouterDeps,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, OidcPublicProvidersResponse>(
    '/auth/oidc/providers',
    async (_req, res) => {
      res.json({ providers: await oidc.listPublicProviders() })
    },
  )

  router.post<Record<string, never>, LoginNextResponse, LoginNextBody>(
    '/auth/login/next',
    validateBody(loginNextBodySchema),
    async (req, res) => {
      res.json({ ...(await loginNext.next(req.body.identifier, clientIp(req))), success: true })
    },
  )

  router.post<Record<string, never>, OidcDiscoverResponse, OidcDiscoverBody>(
    '/auth/oidc/discover',
    validateBody(oidcDiscoverBodySchema),
    async (req, res) => {
      const result = await discovery.discover(req.body.email, clientIp(req))
      if (result.status === 'disabled') {
        return res
          .status(403)
          .json({ error: 'Finding the sign-in provider from the email is turned off here', success: false })
      }
      if (result.status === 'rate_limited') {
        return sendTooManyRequests(
          res,
          result.retry_after_seconds,
          tooManyRequestsMessage(result.retry_after_seconds),
        )
      }
      if (result.status === 'not_found') return res.json({ found: false, success: true })
      const { provider } = result
      res.json({
        found: true,
        provider: {
          allow_signup: provider.allow_signup,
          display_name: provider.display_name,
          id: provider.id,
          preset: provider.preset,
        },
        success: true,
      })
    },
  )

  router.get<Record<string, never>, never>('/auth/oidc/callback', async (req, res) => {
    const params = new URL(req.originalUrl, 'http://callback.invalid').searchParams
    res.redirect(302, await oidc.callback(params))
  })

  router.post<Record<string, never>, OidcLoginResponse, OidcExchangeBody>(
    '/auth/oidc/exchange',
    validateBody(oidcExchangeBodySchema),
    async (req, res) => {
      const result = await oidc.exchange(req.body.code, req.body.verifier)
      if (!result.ok) return res.status(400).json({ error: EXPIRED_CODE_ERROR, success: false })
      res.json({ is_admin: result.is_admin, success: true, token: result.token, username: result.username })
    },
  )

  router.get<Record<string, never>, OidcSignupInfoResponse, unknown, OidcSignupInfoQuery>(
    '/auth/oidc/signup-info',
    validateQuery(oidcSignupInfoQuerySchema),
    async (req, res) => {
      const result = await oidc.signupInfo(req.query.code)
      if (!result.ok) return res.status(400).json({ error: EXPIRED_CODE_ERROR, success: false })
      res.json({ ...result.info, success: true })
    },
  )

  router.post<Record<string, never>, OidcLoginResponse, OidcSignupBody>(
    '/auth/oidc/signup',
    validateBody(oidcSignupBodySchema),
    async (req, res) => {
      const result = await oidc.signup(req.body)
      if (!result.ok && result.status === 429) {
        return sendTooManyRequests(res, result.retry_after_seconds, result.error)
      }
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ is_admin: result.is_admin, success: true, token: result.token, username: result.username })
    },
  )

  router.post<{ provider: string }, OidcStartResponse, OidcStartBody>(
    '/auth/oidc/:provider/start',
    validateBody(oidcStartBodySchema),
    async (req, res) => {
      const result = await oidc.start(req.params.provider, {
        client: req.body.client,
        confirm: req.body.confirm,
        intent: 'login',
        invitation: req.body.invitation,
        login_hint: req.body.login_hint,
      })
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ authorization_url: result.authorization_url, success: true, verifier: result.verifier })
    },
  )

  router.post<{ provider: string }, OidcStartResponse, OidcLinkStartBody>(
    '/account/oidc/:provider/link/start',
    authMiddleware,
    sessionOnly,
    validateBody(oidcLinkStartBodySchema),
    async (req, res) => {
      const result = await oidc.start(req.params.provider, {
        client: req.body.client,
        intent: 'link',
        login_hint: req.body.login_hint,
        username: req.user!,
      })
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ authorization_url: result.authorization_url, success: true, verifier: result.verifier })
    },
  )

  router.post<Record<string, never>, BaseResponse, OidcLinkCompleteBody>(
    '/account/oidc/link/complete',
    authMiddleware,
    sessionOnly,
    validateBody(oidcLinkCompleteBodySchema),
    async (req, res) => {
      const result = await oidc.completeLink(req.user!, req.body.code, req.body.verifier)
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ success: true })
    },
  )

  router.get<Record<string, never>, OidcLinksResponse>(
    '/account/oidc/links',
    authMiddleware,
    async (req, res) => {
      res.json({ ...(await oidc.listLinks(req.user!)), success: true })
    },
  )

  router.delete<{ id: string }, BaseResponse>(
    '/account/oidc/links/:id',
    authMiddleware,
    sessionOnly,
    async (req, res) => {
      const user = req.user!
      const result = await waysIn.changeSignedIn(user, askingToken(req), () =>
        oidc.unlink(user, req.params.id),
      )
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ success: true })
    },
  )

  return router
}
