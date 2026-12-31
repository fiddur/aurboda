import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { PasswordChangeDeps } from '../services/password-change.ts'
import type { AnyMiddleware } from '../typed-router.ts'

import { createAuth } from '../auth.ts'
import { errorResponseBody, httpError, isHttpError } from '../http-error.ts'
import { askingToken, sessionUser } from '../services/bearer-user.ts'
import { createLoginMethodCounter, LAST_LOGIN_METHOD_ERROR } from '../services/login-methods.ts'
import { createOidcService, type OidcServiceDeps } from '../services/oidc.ts'
import { createPasswordChange, createPasswordRemoval } from '../services/password-change.ts'
import { createSessionsValidFrom } from '../services/sessions-valid-from.ts'
import { createWaysIn, SIGNED_OUT_ERROR, type WaysIn } from '../services/ways-in.ts'
import { createTestConfirmations } from '../test/confirmations.ts'
import { createAccountRouter, ONLY_WAY_IN_ERROR } from './account-router.ts'
import { createOidcRouter, type OidcRouterDeps } from './oidc-router.ts'
import { createWebAuthnRouter } from './webauthn-router.ts'

interface Account {
  /** The password of the account's role, which a removal replaces by one nobody knows. */
  role_password: string
  password_login: boolean
  passkeys: string[]
  links: string[]
}

const NOW = new Date('2026-12-28T12:00:00Z')

/** The real routes on one account in memory, whose sessions are real too. */
const setup = (account: Account) => {
  const hooks = { asked: () => {}, beforeWrite: async () => {} }
  const write = async (apply: () => void) => {
    const { beforeWrite } = hooks
    hooks.beforeWrite = async () => {}
    await beforeWrite()
    apply()
    return true
  }

  const now = () => NOW
  const sessionsValidFrom = createSessionsValidFrom({ list: async () => [] })
  const auth = createAuth('test-secret-key-32-bytes-long!!!', {
    now: () => NOW.getTime(),
    sessionsValidFrom: sessionsValidFrom.get,
  })
  const confirmations = createTestConfirmations({ auth, now })
  const queue = createWaysIn({ auth })
  const waysIn: Pick<WaysIn, 'changeSignedIn'> = {
    changeSignedIn: (...change) => {
      const turn = queue.changeSignedIn(...change)
      hooks.asked()
      return turn
    },
  }
  const signedIn: AnyMiddleware = (req, _res, next) => {
    req.user = sessionUser(auth, askingToken(req)) ?? undefined
    next(req.user ? undefined : httpError(401, 'Unauthorized'))
  }

  const loginMethods = createLoginMethodCounter({
    countEnabledOidcLinks: async () => account.links.length,
    countPasskeys: async () => account.passkeys.length,
    getPasswordLogin: async () => account.password_login,
  })
  const passwordDeps: PasswordChangeDeps = {
    audit: async () => {},
    auth,
    checkPassword: async (_username, password) => password === account.role_password,
    createSessionToken: (username, issuedAt) => confirmations.signIn(username, { issuedAt }),
    getPasswordLogin: async () => account.password_login,
    hasAccountRow: async () => true,
    mailer: { sendAccountEmail: async () => 'sent' },
    now,
    passwordSignIn: async () => true,
    sessionsEnded: sessionsValidFrom.set,
    setPassword: async (_username, password) => {
      await write(() => {
        account.role_password = password
      })
    },
    setSessionsValidFrom: async () => true,
  }

  const app = express()
  app.use(express.json())
  app.use(
    '/account',
    createAccountRouter(signedIn, async () => ({ ok: true }), undefined, undefined, {
      beginAttempt: () => ({ allowed: true, inconclusive: () => {}, succeeded: () => {} }),
      change: createPasswordChange(passwordDeps),
      remove: createPasswordRemoval({
        ...passwordDeps,
        carryOver: confirmations.carryOver,
        createToken: auth.createToken,
        hasOtherWayIn: async () => account.passkeys.length + account.links.length > 0,
        newPassword: () => 'random',
        setPasswordLogin: async (_username, enabled) => {
          account.password_login = enabled
          return true
        },
      }),
      waysIn,
    }),
  )
  app.use(
    createOidcRouter(
      signedIn,
      createOidcService({
        loginMethods,
        store: {
          deleteOidcLink: (_username: string, id: string) =>
            write(() => {
              account.links = account.links.filter((link) => link !== id)
            }),
          listOidcLinksForUser: async () => account.links.map((id) => ({ id, provider_enabled: true })),
        },
        wayInChanged: async () => {},
        webHost: 'https://aurboda.example',
      } as unknown as OidcServiceDeps),
      { waysIn } as OidcRouterDeps,
    ),
  )
  app.use(
    '/webauthn',
    createWebAuthnRouter({
      authMiddleware: signedIn,
      loginMethods,
      wayInChanged: async () => {},
      waysIn,
      webAuthn: {
        deleteCredential: (_username: string, id: string) =>
          write(() => {
            account.passkeys = account.passkeys.filter((passkey) => passkey !== id)
          }),
        listCredentials: async () => account.passkeys.map((credential_id) => ({ credential_id })),
      },
    } as unknown as Parameters<typeof createWebAuthnRouter>[0]),
  )
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = isHttpError(err) ? err.status : 500
    res.status(status).json(errorResponseBody(err, status))
  })

  const request = supertest(app)
  const bearer = () => `Bearer ${auth.createToken('alice')}`
  const act = {
    'change the password': () =>
      request
        .post('/account/password')
        .set('Authorization', bearer())
        .send({ current_password: 'old', new_password: 'new' }),
    'delete the passkey': () => request.delete('/webauthn/credentials/p1').set('Authorization', bearer()),
    'remove the password': () =>
      request.delete('/account/password').set('Authorization', bearer()).send({ current_password: 'old' }),
    'unlink the provider': () => request.delete('/account/oidc/links/l1').set('Authorization', bearer()),
  }
  return { act, hooks }
}

type Change = keyof ReturnType<typeof setup>['act']

const PASSWORD: Account = { links: [], passkeys: [], password_login: true, role_password: 'old' }
const NO_PASSWORD: Account = { ...PASSWORD, password_login: false, role_password: 'random' }

const cases: {
  first: Change
  second: Change
  before: Account
  answer: { status: number; error: string }
  after: Account
}[] = [
  {
    after: { ...NO_PASSWORD, passkeys: ['p1'] },
    answer: { error: SIGNED_OUT_ERROR, status: 401 },
    before: { ...PASSWORD, passkeys: ['p1'] },
    first: 'remove the password',
    second: 'delete the passkey',
  },
  {
    after: { ...NO_PASSWORD, links: ['l1'] },
    answer: { error: LAST_LOGIN_METHOD_ERROR, status: 409 },
    before: { ...NO_PASSWORD, links: ['l1'], passkeys: ['p1'] },
    first: 'delete the passkey',
    second: 'unlink the provider',
  },
  {
    after: PASSWORD,
    answer: { error: ONLY_WAY_IN_ERROR, status: 409 },
    before: { ...PASSWORD, links: ['l1'] },
    first: 'unlink the provider',
    second: 'remove the password',
  },
  {
    after: { ...NO_PASSWORD, passkeys: ['p1'] },
    answer: { error: SIGNED_OUT_ERROR, status: 401 },
    before: { ...PASSWORD, passkeys: ['p1'] },
    first: 'remove the password',
    second: 'change the password',
  },
]

describe('two changes to how an account signs in at once', () => {
  test.each(cases)(
    '$second while another request is about to $first: $answer.status',
    async ({ after, answer, before, first, second }) => {
      const account = structuredClone(before)
      const { act, hooks } = setup(account)
      const atWrite = Promise.withResolvers<void>()
      const gate = Promise.withResolvers<void>()
      hooks.beforeWrite = async () => {
        atWrite.resolve()
        await gate.promise
      }
      const firstAnswer = act[first]().then((res) => res)
      await Promise.race([atWrite.promise, firstAnswer])

      const asked = Promise.withResolvers<void>()
      hooks.asked = asked.resolve
      const secondAnswer = act[second]().then((res) => res)
      await Promise.race([asked.promise, secondAnswer])
      gate.resolve()

      expect((await firstAnswer).status).toBe(200)
      const { body, status } = await secondAnswer
      expect({ body, status }).toEqual({
        body: { error: answer.error, success: false },
        status: answer.status,
      })
      expect(account).toEqual(after)
    },
  )
})
