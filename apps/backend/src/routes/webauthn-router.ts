/**
 * Authentication endpoints (`/auth/options`, `/auth/verify`) are unauthenticated
 * — they replace the password check. All other endpoints require an existing
 * session (you must be logged in to manage your own passkeys).
 */
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import type { Client } from 'pg'

import {
  type WebAuthnAuthOptionsBody,
  webauthnAuthOptionsBodySchema,
  type WebAuthnAuthOptionsResponse,
  type WebAuthnAuthVerifyBody,
  webauthnAuthVerifyBodySchema,
  type WebAuthnAuthVerifyResponse,
  type WebAuthnCredentialsResponse,
  type WebAuthnDeleteCredentialResponse,
  type WebAuthnRegistrationOptionsResponse,
  type WebAuthnRegistrationVerifyBody,
  webauthnRegistrationVerifyBodySchema,
  type WebAuthnRegistrationVerifyResponse,
  type WebAuthnSignupOptionsBody,
  webauthnSignupOptionsBodySchema,
  type WebAuthnSignupOptionsResponse,
  type WebAuthnSignupVerifyBody,
  webauthnSignupVerifyBodySchema,
  type WebAuthnSignupVerifyResponse,
  type WebAuthnUpdateCredentialBody,
  webauthnUpdateCredentialBodySchema,
} from '@aurboda/api-spec'
import { randomBytes, randomUUID } from 'node:crypto'

import type { CentralDb } from '../services/central-db.ts'
import type { InvitationAuth } from '../services/invitation.ts'
import type { LoginMethodCounter } from '../services/login-methods.ts'
import type { SessionConfirmations } from '../services/session-confirmations.ts'
import type { WayInNotifier } from '../services/way-in-notices.ts'
import type { WaysIn } from '../services/ways-in.ts'
import type { WebAuthnService } from '../services/webauthn.ts'
import type { AnyMiddleware, TypedRouter } from '../typed-router.ts'

import { RESERVED_USERNAMES } from '../api/auth-routes.ts'
import { sendTooManyRequests } from '../api/rate-limit-middleware.ts'
import { sessionOnly } from '../api/session-only.ts'
import { dropUserDb, makeNewUserDb, query } from '../db/index.ts'
import { insertWebAuthnCredential } from '../db/webauthn.ts'
import { recordNewAccount } from '../services/account-plan.ts'
import { signupGateRefusal } from '../services/account-signup.ts'
import { askingToken } from '../services/bearer-user.ts'
import { LAST_LOGIN_METHOD_ERROR } from '../services/login-methods.ts'
import { notifier, notifyAdminsOfSignup } from '../services/notifications.ts'
import { type SignupBudget, tooManySignupsMessage } from '../services/rate-limit.ts'
import { defaultSignupProfileDeps, saveSignupProfile } from '../services/signup-profile.ts'
import { typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

const USERNAME_REGEX = /^[a-z][a-z0-9_]{2,30}$/

interface WebAuthnRouterDeps {
  authMiddleware: AnyMiddleware
  webAuthn: WebAuthnService
  centralDb: CentralDb
  confirmations: Pick<SessionConfirmations, 'signIn'>
  invitationAuth: InvitationAuth
  signupBudget: SignupBudget
  userDb: Client
  waysIn: Pick<WaysIn, 'changeSignedIn'>
  wayInChanged: WayInNotifier
  /** Refuses deleting the last passkey of an account that has no other way to log in. */
  loginMethods?: LoginMethodCounter
  /** Stores the account's passkey count in the central database after a change. */
  recordPasskeyCount?: (username: string) => Promise<void>
  /** Sends the verification link to a just-signed-up account's email, in the background. */
  startEmailVerification?: (username: string) => void
  now?: () => Date
}

export const createWebAuthnRouter = ({
  authMiddleware,
  webAuthn,
  centralDb,
  confirmations,
  invitationAuth,
  signupBudget,
  userDb,
  waysIn,
  wayInChanged,
  loginMethods,
  recordPasskeyCount,
  startEmailVerification,
  now = () => new Date(),
}: WebAuthnRouterDeps): TypedRouter => {
  const router = typedRouter()

  const passkeysChanged = async (username: string) => {
    await recordPasskeyCount?.(username).catch((e: unknown) =>
      console.error(`⚠️ Failed to record the passkey count of ${username}:`, e),
    )
  }

  const usernameTaken = async (username: string): Promise<boolean> => {
    const existing = await query(userDb, 'SELECT usename FROM pg_user WHERE usename=$1', [username])
    return (existing.rowCount ?? 0) > 0 || (await centralDb.isUsernameDeleted(username))
  }

  /** Checked for the options too, but signup can be closed, or the invitation cancelled, since then. */
  const refusalBeforeCreating = async (username: string, invitation: string | undefined) => {
    const gate = await signupGateRefusal({ centralDb, invitationAuth }, invitation)
    if (gate) return { error: gate, status: 403 }
    return (await usernameTaken(username)) ? { error: 'Username already exists', status: 409 } : null
  }

  router.post<Record<string, never>, WebAuthnSignupOptionsResponse, WebAuthnSignupOptionsBody>(
    '/signup/options',
    validateBody(webauthnSignupOptionsBodySchema),
    async (req, res) => {
      const { username, invitation } = req.body

      const gate = await signupGateRefusal({ centralDb, invitationAuth }, invitation)
      if (gate) {
        res.status(403).json({ error: gate, options_json: '', success: false })
        return
      }

      if (!USERNAME_REGEX.test(username)) {
        res.status(400).json({
          error:
            'Username must be 3-31 characters, start with a letter, and contain only lowercase letters, numbers, and underscores',
          options_json: '',
          success: false,
        })
        return
      }
      if (RESERVED_USERNAMES.includes(username)) {
        res.status(400).json({ error: 'This username is reserved', success: false, options_json: '' })
        return
      }

      if (await usernameTaken(username)) {
        res.status(409).json({ error: 'Username already exists', success: false, options_json: '' })
        return
      }

      const userHandleUuid = randomUUID()
      const options = await webAuthn.getSignupOptions(username, userHandleUuid, invitation)
      res.json({ options_json: JSON.stringify(options), success: true })
    },
  )

  router.post<Record<string, never>, WebAuthnSignupVerifyResponse, WebAuthnSignupVerifyBody>(
    '/signup/verify',
    validateBody(webauthnSignupVerifyBodySchema),
    async (req, res) => {
      const { username, nickname, display_name, email } = req.body

      let response: RegistrationResponseJSON
      try {
        response = JSON.parse(req.body.response_json) as RegistrationResponseJSON
      } catch {
        res.status(400).json({ error: 'Invalid response_json', success: false, verified: false })
        return
      }

      let verifyResult: Awaited<ReturnType<WebAuthnService['verifySignup']>>
      try {
        verifyResult = await webAuthn.verifySignup(username, response)
      } catch (err) {
        console.error('WebAuthn signup verification failed:', err)
        res.status(400).json({ error: 'Verification failed', success: false, verified: false })
        return
      }
      if (!verifyResult.verified || !verifyResult.credential || !verifyResult.userHandleUuid) {
        res.status(400).json({ error: 'Verification failed', success: false, verified: false })
        return
      }

      const { credential, invitation, userHandleUuid } = verifyResult

      const refusal = await refusalBeforeCreating(username, invitation)
      if (refusal) {
        res.status(refusal.status).json({ error: refusal.error, success: false, verified: true })
        return
      }

      // Before anything is stored, so a refusal has nothing to roll back; every exit below without an
      // account gives it back.
      const budget = signupBudget.take()
      if (!budget.allowed) {
        const wait = budget.retry_after_seconds
        return sendTooManyRequests(res, wait, tooManySignupsMessage(wait))
      }

      const logRollbackFailure = (step: string, err: unknown) =>
        console.error(
          `Signup rollback ${step} failed; manual cleanup may be needed for username "${username}":`,
          err,
        )

      // Step 1: bind the user-handle UUID in central DB.
      // A unique-violation (23505) means the username got taken between
      // /options and /verify; report that as 409. Anything else is a
      // transient/server failure and should be 500 so the client knows
      // retry-with-the-same-username is valid.
      try {
        await centralDb.insertWebAuthnUserHandle(username, userHandleUuid)
      } catch (err) {
        signupBudget.giveBack()
        const code = (err as { code?: string }).code
        if (code === '23505') {
          console.warn('WebAuthn signup: username already taken at insert time:', username)
          // Verification succeeded — only persistence collided. `verified: true`
          // matches the API contract (the assertion *was* valid).
          res.status(409).json({ error: 'Username already exists', success: false, verified: true })
          return
        }
        console.error('Failed to insert WebAuthn user handle for signup:', err)
        res.status(500).json({ error: 'Signup failed', success: false, verified: true })
        return
      }

      // Step 2: create the Postgres role + per-user database. Random password
      // — only Postgres ever sees it; we discard it after the connect call.
      // makeNewUserDb is multi-step (CREATE USER + CREATE DATABASE +
      // initializeSchema). A failure mid-way can leave a partial role/DB
      // that blocks future signup attempts, so the rollback drops them —
      // unless CREATE USER itself failed with duplicate_object (42710): then
      // the role belongs to someone else and dropping would destroy their data.
      const randomPassword = randomBytes(32).toString('base64url')
      try {
        await makeNewUserDb(userDb, username, randomPassword)
      } catch (err) {
        signupBudget.giveBack()
        if ((err as { code?: string }).code === '42710') {
          console.warn('WebAuthn signup: role already exists at create time:', username)
          await centralDb
            .deleteWebAuthnUserHandle(username)
            .catch((e) => logRollbackFailure('deleteWebAuthnUserHandle', e))
          res.status(409).json({ error: 'Username already exists', success: false, verified: true })
          return
        }
        console.error('Failed to create user DB during signup; rolling back:', err)
        await dropUserDb(userDb, username).catch((e) => logRollbackFailure('dropUserDb', e))
        await centralDb
          .deleteWebAuthnUserHandle(username)
          .catch((e) => logRollbackFailure('deleteWebAuthnUserHandle', e))
        res.status(500).json({ error: 'Signup failed', success: false, verified: true })
        return
      }
      await recordNewAccount(centralDb, username).catch((e) =>
        console.error(`⚠️ Failed to record account row for ${username}:`, e),
      )

      // Step 3: persist the credential in the user's DB. If this fails we
      // would orphan an account that has no way to log in — roll back.
      try {
        await insertWebAuthnCredential(username, {
          backedUp: credential.backedUp,
          counter: credential.counter,
          credentialId: credential.credentialId,
          deviceType: credential.deviceType,
          nickname: nickname ?? null,
          publicKey: credential.publicKey,
          transports: credential.transports,
        })
      } catch (err) {
        signupBudget.giveBack()
        console.error('Failed to persist credential during signup; rolling back:', err)
        await dropUserDb(userDb, username).catch((e) => logRollbackFailure('dropUserDb', e))
        await centralDb
          .deleteWebAuthnUserHandle(username)
          .catch((e) => logRollbackFailure('deleteWebAuthnUserHandle', e))
        await centralDb.deleteUserAccount(username).catch((e) => logRollbackFailure('deleteUserAccount', e))
        res.status(500).json({ error: 'Signup failed', success: false, verified: true })
        return
      }

      await centralDb
        .setPasswordLogin(username, false)
        .catch((e) => console.error(`⚠️ Failed to mark the password of ${username} unused:`, e))
      await passkeysChanged(username)

      await saveSignupProfile(defaultSignupProfileDeps(centralDb, startEmailVerification), username, {
        display_name,
        email,
      })

      // Step 4: first-user-becomes-admin (mirrors auth-routes.ts /signup).
      const adminCount = await centralDb.getAdminCount()
      let isAdmin = false
      if (adminCount === 0) {
        await centralDb.addAdmin(username)
        isAdmin = true
        console.info(`First user ${username} automatically made admin`)
      }
      void notifyAdminsOfSignup({
        getAdmins: centralDb.getAdmins,
        raiseBestEffort: notifier.raiseBestEffort,
      })(username)

      const token = await confirmations.signIn(username)
      res.json({
        is_admin: isAdmin,
        success: true,
        token,
        username,
        verified: true,
      })
    },
  )

  router.post<Record<string, never>, WebAuthnRegistrationOptionsResponse>(
    '/register/options',
    authMiddleware,
    sessionOnly,
    async (req, res) => {
      const options = await webAuthn.getRegistrationOptions(req.user!)
      res.json({ options_json: JSON.stringify(options), success: true })
    },
  )

  router.post<Record<string, never>, WebAuthnRegistrationVerifyResponse, WebAuthnRegistrationVerifyBody>(
    '/register/verify',
    authMiddleware,
    sessionOnly,
    validateBody(webauthnRegistrationVerifyBodySchema),
    async (req, res) => {
      let response: RegistrationResponseJSON
      try {
        response = JSON.parse(req.body.response_json) as RegistrationResponseJSON
      } catch {
        res.status(400).json({ error: 'Invalid response_json', success: false, verified: false })
        return
      }

      try {
        const result = await webAuthn.verifyRegistration(req.user!, response, req.body.nickname)
        if (!result.verified) {
          res.status(400).json({ error: 'Verification failed', success: false, verified: false })
          return
        }
        await passkeysChanged(req.user!)
        await wayInChanged(req.user!, 'passkey_added', req.body.nickname)
        res.json({ credential_id: result.credentialId, success: true, verified: true })
      } catch (err) {
        // Don't leak the underlying error string to authenticated callers either —
        // it can include implementation details from `@simplewebauthn/server`.
        console.error('WebAuthn registration verification failed:', err)
        res.status(400).json({ error: 'Verification failed', success: false, verified: false })
      }
    },
  )

  router.post<Record<string, never>, WebAuthnAuthOptionsResponse, WebAuthnAuthOptionsBody>(
    '/auth/options',
    validateBody(webauthnAuthOptionsBodySchema),
    async (_req, res) => {
      const options = await webAuthn.getAuthenticationOptions()
      res.json({ options_json: JSON.stringify(options), success: true })
    },
  )

  router.post<Record<string, never>, WebAuthnAuthVerifyResponse, WebAuthnAuthVerifyBody>(
    '/auth/verify',
    validateBody(webauthnAuthVerifyBodySchema),
    async (req, res) => {
      let response: AuthenticationResponseJSON
      try {
        response = JSON.parse(req.body.response_json) as AuthenticationResponseJSON
      } catch {
        res.status(400).json({ error: 'Invalid response_json', success: false, verified: false })
        return
      }

      try {
        const checkedFrom = now()
        const result = await webAuthn.verifyAuthentication(response)
        if (!result.verified || !result.user) {
          res.status(401).json({ error: 'Verification failed', success: false, verified: false })
          return
        }
        const token = await confirmations.signIn(result.user, { issuedAt: checkedFrom })
        const isAdmin = await centralDb.isAdmin(result.user)
        res.json({
          is_admin: isAdmin,
          success: true,
          token,
          username: result.user,
          verified: true,
        })
      } catch (err) {
        // Generic error to the caller; full detail in server logs.
        console.error('WebAuthn authentication verification failed:', err)
        res.status(401).json({ error: 'Verification failed', success: false, verified: false })
      }
    },
  )

  router.get<Record<string, never>, WebAuthnCredentialsResponse>(
    '/credentials',
    authMiddleware,
    async (req, res) => {
      const credentials = await webAuthn.listCredentials(req.user!)
      res.json({ credentials, success: true })
    },
  )

  router.patch<{ id: string }, WebAuthnDeleteCredentialResponse, WebAuthnUpdateCredentialBody>(
    '/credentials/:id',
    authMiddleware,
    validateBody(webauthnUpdateCredentialBodySchema),
    async (req, res) => {
      const ok = await webAuthn.renameCredential(req.user!, req.params.id, req.body.nickname)
      if (!ok) {
        res.status(404).json({ error: 'Credential not found', success: false })
        return
      }
      res.json({ success: true })
    },
  )

  router.delete<{ id: string }, WebAuthnDeleteCredentialResponse>(
    '/credentials/:id',
    authMiddleware,
    sessionOnly,
    async (req, res) => {
      const user = req.user!
      await waysIn.changeSignedIn(user, askingToken(req), async () => {
        const credentials = await webAuthn.listCredentials(user)
        const passkey = credentials.find(({ credential_id }) => credential_id === req.params.id)
        if (passkey && loginMethods && (await loginMethods(user)) <= 1) {
          res.status(409).json({ error: LAST_LOGIN_METHOD_ERROR, success: false })
          return
        }
        if (!passkey || !(await webAuthn.deleteCredential(user, req.params.id))) {
          res.status(404).json({ error: 'Credential not found', success: false })
          return
        }
        await passkeysChanged(user)
        await wayInChanged(user, 'passkey_deleted', passkey.nickname)
        res.json({ success: true })
      })
    },
  )

  return router
}
