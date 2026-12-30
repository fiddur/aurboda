/**
 * These stay close to server setup (vs being moved into a Router) because they
 * directly use the central DB, user DB connection, and the Auth instance.
 */
import type {
  AndroidApp,
  ApiTokenResponse,
  ApiTokensResponse,
  AuthTokenResponse,
  BaseResponse,
  ConfirmationResponse,
  CreateApiTokenBody,
  CreateApiTokenResponse,
  LoginResponse,
  ServerStatusResponse,
  SessionInfoResponse,
  SessionTokenResponse,
  SignupBody,
  SignupResponse,
  UpdateApiTokenBody,
  VersionResponse,
} from '@aurboda/api-spec'
import type { Express } from 'express'
import type { Client } from 'pg'

import {
  createApiTokenBodySchema,
  NO_ACCOUNT_RECORD_ERROR,
  signupBodySchema,
  updateApiTokenBodySchema,
} from '@aurboda/api-spec'

import type { Auth } from '../auth.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { ConfirmationWait } from '../services/confirmation-wait.ts'
import type { InvitationAuth } from '../services/invitation.ts'
import type { PasswordOnlyAccounts } from '../services/password-only-accounts.ts'
import type { ConfirmationWays, SessionConfirmations } from '../services/session-confirmations.ts'
import type { SessionRevocation } from '../services/session-revocation.ts'
import type { AnyMiddleware } from '../typed-router.ts'
import type { FailedLogins } from './rate-limit-middleware.ts'

import { isInvalidPasswordError, loginToUserDb, makeNewUserDb, query } from '../db/index.ts'
import { httpError, isHttpError } from '../http-error.ts'
import { readBillingSettings } from '../services/account-plan.ts'
import { type AccountSignupDeps, createAccount } from '../services/account-signup.ts'
import {
  createApiToken,
  listApiTokens,
  MAX_API_TOKENS_PER_USER,
  revokeApiToken,
  updateApiToken,
} from '../services/api-tokens.ts'
import { appVersion } from '../services/app-version.ts'
import { auditInfo, pruneAuditLog } from '../services/audit-log.ts'
import { askingToken, isSignedIn, sessionUser } from '../services/bearer-user.ts'
import { isEmailConfigured } from '../services/email.ts'
import { notifier, notifyAdminsOfSignup } from '../services/notifications.ts'
import { readOfficialFeedSetting } from '../services/official-feed.ts'
import { readPublicTagPages } from '../services/public-tags.ts'
import { type SignupBudget, tooManyFailedLoginsMessage } from '../services/rate-limit.ts'
import { isSignInAccount, type SignInAccountDeps } from '../services/sign-in-account.ts'
import { readPasswordSignIn, readSignInSettings } from '../services/sign-in-settings.ts'
import { defaultSignupProfileDeps } from '../services/signup-profile.ts'
import { readSupportContacts } from '../services/support-contacts.ts'
import { validateBody } from '../validation.ts'
import { sendTooManyRequests } from './rate-limit-middleware.ts'
import { sessionOnly } from './session-only.ts'

interface AuthRoutesDeps extends SignInAccountDeps {
  /** The Android app this server carries (`services/android-app.ts`), told in `/status`. */
  androidApp: AndroidApp | null
  httpd: Express
  auth: Auth
  authMiddleware: AnyMiddleware
  centralDb: CentralDb
  confirmations: SessionConfirmations
  confirmationWait: ConfirmationWait
  confirmationWays: (username: string) => Promise<ConfirmationWays>
  failedLogins: FailedLogins
  invitationAuth: InvitationAuth
  userDb: Client
  unauthorized: Error
  passwordOnly: Pick<PasswordOnlyAccounts, 'isPasswordOnly'>
  sessionRevocation: Pick<SessionRevocation, 'signOutEverywhere'>
  signupBudget: SignupBudget
  /** Takes back the notice that a token expires at `expiresAt`, once that no longer holds. */
  clearApiTokenNotice: (user: string, id: string, expiresAt: string | null) => Promise<void>
  /** Sends the verification link to a just-signed-up account's email, in the background. */
  startEmailVerification?: (username: string) => void
  now?: () => Date
}

export { isValidUsername, RESERVED_USERNAMES, USERNAME_REGEX } from '../services/account-signup.ts'

export const PASSWORD_SIGNUP_OFF_ERROR =
  'Password sign-up is turned off on this server. Sign up with a passkey or a sign-in provider.'

export const PASSWORD_LOGIN_OFF_ERROR =
  'Password sign-in is turned off on this server. Sign in with your passkey or your sign-in provider.'

export const TOO_MANY_WAITS_ERROR = 'This was started too often in the last hour. Try again later.'

/** A database failure is logged here and not told; an `httpError` was written for the client, and the central handler logs it. */
const passwordCheckFault = (user: string, err: unknown): Error => {
  if (isHttpError(err)) return err
  console.error(`Login for ${user} failed to reach the database (not a bad password):`, err)
  return httpError(503, 'Service unavailable')
}

/** The account creation `/signup` uses, for the other ways to sign up. */
export const accountSignupDeps = ({
  centralDb,
  confirmations,
  invitationAuth,
  signupBudget,
  userDb,
  startEmailVerification,
}: Pick<
  AuthRoutesDeps,
  'centralDb' | 'confirmations' | 'invitationAuth' | 'signupBudget' | 'userDb' | 'startEmailVerification'
>): AccountSignupDeps => ({
  centralDb,
  createToken: (username) => confirmations.signIn(username),
  invitationAuth,
  makeNewUserDb: (username, password) => makeNewUserDb(userDb, username, password),
  notifyAdmins: (username) =>
    void notifyAdminsOfSignup({
      getAdmins: centralDb.getAdmins,
      raiseBestEffort: notifier.raiseBestEffort,
    })(username),
  roleExists: async (username) => {
    const existing = await query(userDb, 'SELECT usename FROM pg_user WHERE usename=$1', [username])
    return (existing.rowCount ?? 0) > 0
  },
  signupBudget,
  signupProfile: defaultSignupProfileDeps(centralDb, startEmailVerification),
})

export const registerAuthRoutes = ({
  androidApp,
  httpd,
  auth,
  authMiddleware,
  centralDb,
  clearApiTokenNotice,
  confirmations,
  confirmationWait,
  confirmationWays,
  failedLogins,
  invitationAuth,
  userDb,
  unauthorized,
  userExists,
  passwordOnly,
  serviceRole,
  sessionRevocation,
  signupBudget,
  startEmailVerification,
  now = () => new Date(),
}: AuthRoutesDeps): void => {
  const signupDeps = accountSignupDeps({
    centralDb,
    confirmations,
    invitationAuth,
    signupBudget,
    startEmailVerification,
    userDb,
  })

  httpd.get<Record<string, never>, VersionResponse>('/version', (_req, res) => {
    res.json({
      build_sha: process.env.BUILD_SHA ?? 'dev',
      success: true,
    })
  })

  httpd.get<Record<string, never>, ServerStatusResponse>('/status', async (_req, res) => {
    const [signupMode, officialFeed, billing, publicTagPages, contacts, emailEnabled, signIn] =
      await Promise.all([
        centralDb.getSignupMode(),
        readOfficialFeedSetting(centralDb),
        readBillingSettings(centralDb),
        readPublicTagPages(centralDb),
        readSupportContacts(centralDb),
        isEmailConfigured(centralDb),
        readSignInSettings(centralDb),
      ])
    const officialFeedLive =
      officialFeed.remote_authors.length > 0 ||
      (await Promise.all(officialFeed.users.map(userExists))).some(Boolean)
    res.json({
      android_app: androidApp,
      billing_enabled: billing.enabled,
      contact_fediverse: contacts.contact_fediverse || null,
      contact_reddit: contacts.contact_reddit || null,
      email_enabled: emailEnabled,
      federation: true,
      official_feed: officialFeedLive,
      oidc_dynamic_registration: signIn.dynamic_registration,
      password_sign_in: signIn.password_sign_in,
      product: 'aurboda',
      public_tag_pages: publicTagPages,
      signup_allowed: signupMode === 'open',
      signup_mode: signupMode,
      success: true,
      version: appVersion(),
      ...(billing.enabled && { price_text: billing.price_text || null, trial_days: billing.trial_days }),
    })
  })

  httpd.post<Record<string, never>, SignupResponse, SignupBody>(
    '/signup',
    validateBody(signupBodySchema),
    async (req, res, next) => {
      const { username, password, invitation, display_name, email } = req.body
      try {
        if (!(await readPasswordSignIn(centralDb))) {
          res.status(403).json({ error: PASSWORD_SIGNUP_OFF_ERROR, success: false })
          return
        }
        const result = await createAccount(signupDeps, {
          display_name,
          email,
          invitation,
          password,
          username,
        })
        if (!result.ok) {
          if (result.status === 429) return sendTooManyRequests(res, result.retry_after_seconds, result.error)
          res.status(result.status).json({ error: result.error, success: false })
          return
        }
        res.json({ is_admin: result.is_admin, success: true, token: result.token })
      } catch (err) {
        console.error('Signup error:', err)
        next(err)
      }
    },
  )

  /** Whether password sign-in is off and `user` has no other way in. Rejects with the 403 when there is another one. */
  const needsAnotherWayIn = async (user: string): Promise<boolean> => {
    if (await readPasswordSignIn(centralDb)) return false
    if (await passwordOnly.isPasswordOnly(user)) return true
    throw httpError(403, PASSWORD_LOGIN_OFF_ERROR)
  }

  httpd.post<Record<string, never>, LoginResponse>('/login', async (req, res, next) => {
    const { username, password } = req.body ?? {}
    const user = typeof username === 'string' ? username.trim() : username
    if (!user || typeof user !== 'string' || !password || typeof password !== 'string') {
      return next(unauthorized)
    }

    const attempt = failedLogins.begin(req, user)
    if (!attempt.allowed) {
      const wait = attempt.retry_after_seconds
      return sendTooManyRequests(res, wait, tooManyFailedLoginsMessage(wait))
    }

    const isAccount = await isSignInAccount(user, { serviceRole, userExists }).catch((err: unknown) => {
      attempt.inconclusive()
      throw err
    })
    if (!isAccount) return next(unauthorized)

    // The session counts from before the check: a change that ends the sessions while this runs ends this one too.
    const checkedFrom = now()
    // Only a password Postgres itself rejects is a failed login; anything else
    // is a server fault, logged here and answered 503.
    try {
      await loginToUserDb(user, password)
    } catch (err) {
      if (isInvalidPasswordError(err)) return next(unauthorized)
      attempt.inconclusive()
      return next(passwordCheckFault(user, err))
    }

    let addLoginMethod: boolean
    try {
      addLoginMethod = await needsAnotherWayIn(user)
    } catch (err) {
      attempt.inconclusive()
      return next(err)
    }

    // No schema work here. Login only authenticates: the deploy-time sweep and
    // the auth middleware migrate, and `query()` repairs drift lazily when a
    // statement hits a schema error (#1125).
    const token = await confirmations.signIn(user, { issuedAt: checkedFrom })
    if (!isSignedIn(auth, token)) {
      attempt.inconclusive()
      return next(unauthorized)
    }
    attempt.succeeded()
    const isAdmin = await centralDb.isAdmin(user)

    centralDb
      .getAuditLogRetentionDays()
      .then((days) => pruneAuditLog(user, days))
      .catch(() => {})

    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ is_admin: isAdmin, token, ...(addLoginMethod && { add_login_method: true }) }))
  })

  // Deprecated for `POST /auth/tokens`, but kept: agents hold such tokens, and the web session is one.
  httpd.get<Record<string, never>, AuthTokenResponse>(
    '/auth/token',
    authMiddleware,
    sessionOnly,
    (req, res, next) => {
      // Read again and minted without an await, as in a renewal.
      const user = sessionUser(auth, askingToken(req))
      if (user === null) return next(unauthorized)
      res.json({ success: true, token: auth.createToken(user) })
    },
  )

  httpd.get<Record<string, never>, SessionInfoResponse>('/auth/session', authMiddleware, async (req, res) => {
    const username = req.user!
    res.json({ is_admin: await centralDb.isAdmin(username), success: true, username })
  })

  const readConfirmation = async (username: string, token: string): Promise<ConfirmationResponse> => {
    const [confirmedUntil, waitUntil, ways] = await Promise.all([
      confirmations.confirmedUntil(username, token),
      confirmations.waitUntil(username, token),
      confirmationWays(username),
    ])
    return {
      ...ways,
      confirmed_until: confirmedUntil?.toISOString() ?? null,
      success: true,
      wait_until: waitUntil?.toISOString() ?? null,
    }
  }

  httpd.get<Record<string, never>, ConfirmationResponse>(
    '/auth/confirmation',
    authMiddleware,
    sessionOnly,
    async (req, res) => {
      res.json(await readConfirmation(req.user!, askingToken(req)))
    },
  )

  httpd.post<Record<string, never>, ConfirmationResponse>(
    '/auth/confirmation/wait',
    authMiddleware,
    sessionOnly,
    async (req, res) => {
      const username = req.user!
      const token = askingToken(req)
      const started = await confirmationWait.start(username, token)
      if (!started.ok) return sendTooManyRequests(res, started.retry_after_seconds, TOO_MANY_WAITS_ERROR)
      res.json(await readConfirmation(username, token))
    },
  )

  httpd.post<Record<string, never>, SessionTokenResponse>(
    '/auth/session/renew',
    authMiddleware,
    sessionOnly,
    async (req, res, next) => {
      // Read again in the step that mints: the sessions may have been ended since the middleware
      // read it, and the new token would be issued after that.
      const asking = askingToken(req)
      const username = sessionUser(auth, asking)
      if (!username) return next(unauthorized)
      const token = auth.createToken(username, { renewable: true })
      await confirmations.carryOver(asking, token)
      res.json({ success: true, token })
    },
  )

  httpd.post<Record<string, never>, SessionTokenResponse | BaseResponse>(
    '/auth/sessions/revoke-all',
    authMiddleware,
    sessionOnly,
    async (req, res, next) => {
      const asking = askingToken(req)
      const result = await sessionRevocation.signOutEverywhere(
        req.user!,
        () => isSignedIn(auth, asking),
        asking,
      )
      if (!result.ok) {
        if (result.error === 'signed_out') return next(unauthorized)
        res.status(409).json({ error: NO_ACCOUNT_RECORD_ERROR, success: false })
        return
      }
      res.json({ success: true, token: result.token })
    },
  )

  const apiTokenDeps = { centralDb, isAdmin: centralDb.isAdmin, now }

  const clearNotice = (user: string, id: string, expiresAt: string | null): void => {
    clearApiTokenNotice(user, id, expiresAt).catch((err: unknown) => {
      console.error(`Failed to clear the expiry notice of API token ${id}:`, err)
    })
  }

  httpd.get<Record<string, never>, ApiTokensResponse>('/auth/tokens', authMiddleware, async (req, res) => {
    res.json({ success: true, tokens: await listApiTokens(apiTokenDeps, req.user!) })
  })

  httpd.post<Record<string, never>, CreateApiTokenResponse | BaseResponse, CreateApiTokenBody>(
    '/auth/tokens',
    authMiddleware,
    sessionOnly,
    validateBody(createApiTokenBodySchema),
    async (req, res) => {
      const user = req.user!
      const result = await createApiToken(apiTokenDeps, user, req.body)
      if (!result.ok) {
        const error =
          result.reason === 'too_many'
            ? `You have ${MAX_API_TOKENS_PER_USER} API tokens already. Revoke one you no longer use first.`
            : result.message
        res.status(400).json({ error, success: false })
        return
      }
      const { expires_at, id, name, scopes } = result.api_token
      auditInfo(user, 'auth', 'API token created', { expires_at, id, name, scopes })
      res.json({ api_token: result.api_token, success: true, token: result.token })
    },
  )

  httpd.patch<{ id: string }, ApiTokenResponse | BaseResponse, UpdateApiTokenBody>(
    '/auth/tokens/:id',
    authMiddleware,
    sessionOnly,
    validateBody(updateApiTokenBodySchema),
    async (req, res) => {
      const user = req.user!
      const result = await updateApiToken(apiTokenDeps, user, req.params.id, req.body)
      if (!result.ok) {
        if (result.reason === 'not_found') {
          res.status(404).json({ error: 'API token not found', success: false })
        } else res.status(400).json({ error: result.message, success: false })
        return
      }
      const { api_token, changes } = result
      if (changes.expires_at) clearNotice(user, api_token.id, changes.expires_at.from)
      if (Object.keys(changes).length > 0) {
        auditInfo(user, 'auth', 'API token changed', { changes, id: api_token.id, name: api_token.name })
      }
      res.json({ api_token, success: true })
    },
  )

  httpd.delete<{ id: string }, BaseResponse>(
    '/auth/tokens/:id',
    authMiddleware,
    sessionOnly,
    async (req, res) => {
      const user = req.user!
      const tokens = await listApiTokens(apiTokenDeps, user)
      const revoked = tokens.find((token) => token.id === req.params.id)
      if (!revoked || !(await revokeApiToken(apiTokenDeps, user, req.params.id))) {
        res.status(404).json({ error: 'API token not found', success: false })
        return
      }
      clearNotice(user, revoked.id, revoked.expires_at)
      auditInfo(user, 'auth', 'API token revoked', { id: revoked.id, name: revoked.name })
      res.json({ success: true })
    },
  )
}
