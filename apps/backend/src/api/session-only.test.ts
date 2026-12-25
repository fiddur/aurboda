import type { Client } from 'pg'

import { SESSION_ONLY_OPERATIONS } from '@aurboda/api-spec'
import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { Auth } from '../auth.ts'
import type { AccountDeleter } from '../services/account-deletion.ts'
import type { AccountEmailDeps } from '../services/account-email.ts'
import type { AdminUsers } from '../services/admin-users.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { InvitationAuth } from '../services/invitation.ts'
import type { LoginNext } from '../services/login-next.ts'
import type { OidcDiscovery } from '../services/oidc-discovery.ts'
import type { OidcService } from '../services/oidc.ts'
import type { PasswordOnlyAccounts } from '../services/password-only-accounts.ts'
import type { SignupBudget } from '../services/rate-limit.ts'
import type { SessionRevocation } from '../services/session-revocation.ts'
import type { WebAuthnService } from '../services/webauthn.ts'
import type { AnyMiddleware } from '../typed-router.ts'
import type { FailedLogins } from './rate-limit-middleware.ts'

import { errorResponseBody, isHttpError } from '../http-error.ts'
import { type AccountPasswordDeps, createAccountRouter } from '../routes/account-router.ts'
import { createAdminRouter } from '../routes/admin-router.ts'
import { createOAuthConsentRouter } from '../routes/oauth-consent-router.ts'
import { createOidcRouter } from '../routes/oidc-router.ts'
import { createWebAuthnRouter } from '../routes/webauthn-router.ts'
import { registerAuthRoutes } from './auth-routes.ts'
import { SESSION_ONLY_MESSAGE } from './session-only.ts'

const signedIn: AnyMiddleware = (req, _res, next) => {
  req.user = 'alice'
  next()
}

const none = <T>() => ({}) as T

// Every dependency is empty: a guarded route answers before it touches one, and a route that
// lost its guard fails here with a 500 instead.
const build = () => {
  const app = express()
  app.use(express.json())
  registerAuthRoutes({
    auth: none<Auth>(),
    authMiddleware: signedIn,
    centralDb: none<CentralDb>(),
    failedLogins: none<FailedLogins>(),
    httpd: app,
    invitationAuth: none<InvitationAuth>(),
    passwordOnly: none<PasswordOnlyAccounts>(),
    sessionRevocation: none<SessionRevocation>(),
    signupBudget: none<SignupBudget>(),
    unauthorized: new Error('Unauthorized'),
    userDb: none<Client>(),
    userExists: async () => true,
  })
  app.use('/oauth', createOAuthConsentRouter(signedIn, { centralDb: none<CentralDb>() }))
  app.use(
    '/account',
    createAccountRouter(
      signedIn,
      none<AccountDeleter>(),
      undefined,
      none<AccountEmailDeps>(),
      none<AccountPasswordDeps>(),
    ),
  )
  app.use(
    createOidcRouter(signedIn, none<OidcService>(), {
      clientIp: () => undefined,
      discovery: none<OidcDiscovery>(),
      loginNext: none<LoginNext>(),
    }),
  )
  app.use(
    '/webauthn',
    createWebAuthnRouter({
      signupBudget: none<SignupBudget>(),
      auth: none<Auth>(),
      authMiddleware: signedIn,
      centralDb: none<CentralDb>(),
      invitationAuth: none<InvitationAuth>(),
      userDb: none<Client>(),
      webAuthn: none<WebAuthnService>(),
    }),
  )
  app.use(
    '/admin',
    createAdminRouter(
      signedIn,
      (_req, _res, next) => next(),
      none<CentralDb>(),
      none<AdminUsers>(),
      none<InvitationAuth>(),
      '',
      none<Parameters<typeof createAdminRouter>[6]>(),
      async () => true,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      none<SessionRevocation>(),
    ),
  )
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = isHttpError(err) ? err.status : 500
    res.status(status).json(errorResponseBody(err, status))
  })
  return supertest(app)
}

const guarded = SESSION_ONLY_OPERATIONS.map((operation) => {
  const [method, path] = operation.split(' ')
  return [
    method.toLowerCase() as 'delete' | 'get' | 'post' | 'put',
    path.replaceAll(/\{\w+\}/g, 'some-id'),
  ] as const
})

describe('sessionOnly', () => {
  test.each(guarded)('%s %s refuses an API token', async (method, path) => {
    const res = await build()[method](path).set('Authorization', 'Bearer aur_pat_anything').send({})

    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: SESSION_ONLY_MESSAGE, success: false })
  })

  test.each(guarded)('%s %s lets a session token past the guard', async (method, path) => {
    const res = await build()[method](path).set('Authorization', 'Bearer a-session-token').send({})

    expect(res.status).not.toBe(403)
  })
})
