import { NO_ACCOUNT_RECORD_ERROR, NO_PASSWORD_TO_CHANGE_ERROR } from '@aurboda/api-spec'
import express, { type RequestHandler } from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { AccountDeleter } from '../services/account-deletion.ts'
import type { VerificationSendResult } from '../services/account-recovery.ts'
import type { UserAccount } from '../services/central-user-accounts.ts'
import type { PasswordAttempt, PasswordChanger, PasswordRemover } from '../services/password-change.ts'

import { SESSION_ONLY_MESSAGE } from '../api/session-only.ts'
import { errorResponseBody, httpError, isHttpError } from '../http-error.ts'
import { createWaysIn, SIGNED_OUT_ERROR, WAYS_IN_BUSY_ERROR, type WaysIn } from '../services/ways-in.ts'
import {
  createAccountRouter,
  NO_PASSWORD_TO_REMOVE_ERROR,
  ONLY_WAY_IN_ERROR,
  PASSWORD_CHANGE_OFF_ERROR,
  PASSWORD_CHANGED_SIGNED_OUT_ERROR,
  PASSWORD_REMOVED_SIGNED_OUT_ERROR,
  WRONG_CURRENT_PASSWORD_ERROR,
} from './account-router.ts'

const asAlice: RequestHandler = (req, _res, next) => {
  req.user = 'alice'
  next()
}

const buildApp = (deleteAccount: AccountDeleter) => {
  const app = express()
  app.use(express.json())
  app.use('/account', createAccountRouter(asAlice, deleteAccount))
  return app
}

describe('DELETE /account', () => {
  test('deletes the caller with the typed confirmation', async () => {
    const deleteAccount = vi.fn<AccountDeleter>(async () => ({ ok: true }))
    const res = await supertest(buildApp(deleteAccount))
      .delete('/account')
      .send({ confirm_username: 'alice' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ success: true })
    expect(deleteAccount).toHaveBeenCalledWith('alice', { actor: 'alice', confirmUsername: 'alice' })
  })

  test.each([
    ['confirmation_mismatch', 400],
    ['not_found', 404],
    ['last_admin', 409],
    ['drop_failed', 500],
  ] as const)('maps %s to %i', async (error, status) => {
    const deleteAccount: AccountDeleter = async () => ({ error, message: `nope: ${error}`, ok: false })
    const res = await supertest(buildApp(deleteAccount)).delete('/account').send({ confirm_username: 'bob' })

    expect(res.status).toBe(status)
    expect(res.body).toEqual({ error: `nope: ${error}`, success: false })
  })

  test('400 without a confirmation', async () => {
    const deleteAccount = vi.fn<AccountDeleter>(async () => ({ ok: true }))
    const res = await supertest(buildApp(deleteAccount)).delete('/account').send({})

    expect(res.status).toBe(400)
    expect(deleteAccount).not.toHaveBeenCalled()
  })
})

describe('GET /account/plan', () => {
  test("returns the caller's plan", async () => {
    const plan = {
      billing_enabled: true,
      ends_at: '2027-02-04T00:00:00.000Z',
      expiring_soon: false,
      payment_url: 'https://pay.example',
      plan: 'trial' as const,
      price_text: '3 € / month',
      read_only_at: '2027-02-18T00:00:00.000Z',
      state: 'trial' as const,
    }
    const getMyPlan = vi.fn(async () => plan)
    const app = express()
    app.use(express.json())
    app.use('/account', createAccountRouter(asAlice, vi.fn<AccountDeleter>(), { getMyPlan }))

    const res = await supertest(app).get('/account/plan')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ success: true, ...plan })
    expect(getMyPlan).toHaveBeenCalledWith('alice')
  })
})

describe('/account/email', () => {
  const account = (email: string | null, verified = false): UserAccount => ({
    created_at: null,
    email,
    email_recovery_from: null,
    email_verified_at: verified ? new Date('2026-11-02T00:00:00Z') : null,
    inserted_at: new Date('2026-11-01T00:00:00Z'),
    paid_until: null,
    plan: null,
    plan_note: null,
    pre_existing: false,
    trial_ends_at: null,
    username: 'alice',
  })

  const NOW = new Date('2026-12-25T12:00:00Z')
  const HELD_UNTIL = '2026-12-28T12:00:00.000Z'

  const buildEmailApp = (
    initial: string | null,
    {
      hasRow = true,
      verified = false,
      emailEnabled = true,
      sendResult = 'sent' as VerificationSendResult,
    } = {},
  ) => {
    let stored = account(initial, verified)
    const centralDb = {
      getUserAccount: vi.fn(async (_username: string) => (hasRow ? stored : null)),
      setUserEmail: vi.fn(async (_username: string, email: string | null, recoveryFrom: Date) => {
        if (!hasRow) return null
        const wasVerified = stored.email_verified_at !== null
        const same = email === stored.email
        stored = {
          ...account(email, same && wasVerified),
          email_recovery_from: wasVerified && !same ? recoveryFrom : stored.email_recovery_from,
        }
        return stored
      }),
    }
    const sendVerification = vi.fn(async (_username: string) => sendResult)
    const app = express()
    app.use(express.json())
    app.use(
      '/account',
      createAccountRouter(asAlice, vi.fn<AccountDeleter>(), undefined, {
        audit: async () => {},
        centralDb,
        emailEnabled: async () => emailEnabled,
        now: () => NOW,
        sendChangeNotice: async () => {},
        sendVerification,
      }),
    )
    return { app, centralDb, sendVerification }
  }

  test("GET returns the caller's email, whether it is verified and whether email is on", async () => {
    expect(
      (await supertest(buildEmailApp('alice@example.com', { verified: true }).app).get('/account/email'))
        .body,
    ).toEqual({
      email: 'alice@example.com',
      email_enabled: true,
      recovery_available_at: null,
      success: true,
      verified: true,
    })
    expect(
      (await supertest(buildEmailApp(null, { emailEnabled: false }).app).get('/account/email')).body,
    ).toEqual({
      email: null,
      email_enabled: false,
      recovery_available_at: null,
      success: true,
      verified: false,
    })
  })

  test('PUT stores the trimmed address as typed and sends it a verification link', async () => {
    const { centralDb, app, sendVerification } = buildEmailApp(null)
    const res = await supertest(app).put('/account/email').send({ email: '  Alice@Example.com ' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      email: 'Alice@Example.com',
      email_enabled: true,
      recovery_available_at: null,
      success: true,
      verified: false,
    })
    expect(centralDb.setUserEmail).toHaveBeenCalledWith('alice', 'Alice@Example.com', new Date(HELD_UNTIL))
    expect(sendVerification).toHaveBeenCalledWith('alice')
  })

  test('PUT of the same verified address keeps it verified and sends nothing', async () => {
    const { app, sendVerification } = buildEmailApp('alice@example.com', { verified: true })
    const res = await supertest(app).put('/account/email').send({ email: 'alice@example.com' })

    expect(res.body).toMatchObject({ email: 'alice@example.com', verified: true })
    expect(sendVerification).not.toHaveBeenCalled()
  })

  test.each([null, '', '   '])('PUT %j clears the address and sends nothing', async (email) => {
    const { centralDb, app, sendVerification } = buildEmailApp('alice@example.com', { verified: true })
    const res = await supertest(app).put('/account/email').send({ email })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      email: null,
      email_enabled: true,
      recovery_available_at: HELD_UNTIL,
      success: true,
      verified: false,
    })
    expect(centralDb.setUserEmail).toHaveBeenCalledWith('alice', null, new Date(HELD_UNTIL))
    expect(sendVerification).not.toHaveBeenCalled()
  })

  test('PUT is a 409 for an account without a row yet', async () => {
    const { app } = buildEmailApp(null, { hasRow: false })
    const res = await supertest(app).put('/account/email').send({ email: 'alice@example.com' })

    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false })
    expect(res.body.error).toContain("isn't fully set up yet")
  })

  test.each([{ email: 'not-an-email' }, { email: `${'a'.repeat(250)}@example.com` }, {}])(
    'PUT %j is a 400',
    async (body) => {
      const { centralDb, app } = buildEmailApp(null)
      const res = await supertest(app).put('/account/email').send(body)

      expect(res.status).toBe(400)
      expect(centralDb.setUserEmail).not.toHaveBeenCalled()
    },
  )

  test.each([
    ['sent', 200],
    ['already_verified', 200],
  ] as const)('POST /email/verification answers %s', async (result, status) => {
    const { app } = buildEmailApp('alice@example.com', { sendResult: result })
    const res = await supertest(app).post('/account/email/verification')
    expect(res.status).toBe(status)
    expect(res.body).toEqual({ status: result, success: true })
  })

  test.each([
    ['no_email', 400],
    ['not_configured', 409],
    ['rate_limited', 429],
    ['failed', 502],
  ] as const)('POST /email/verification maps %s to %i', async (result, status) => {
    const { app } = buildEmailApp('alice@example.com', { sendResult: result })
    const res = await supertest(app).post('/account/email/verification')
    expect(res.status).toBe(status)
    expect(res.body.success).toBe(false)
  })
})

describe('POST /account/password', () => {
  const buildPasswordApp = (
    change: PasswordChanger,
    remove: PasswordRemover = vi.fn<PasswordRemover>(),
    waysIn: Pick<WaysIn, 'changeSignedIn'> = createWaysIn({ auth: { getUsernameFromToken: () => 'alice' } }),
  ) => {
    const attempt = { allowed: true as const, inconclusive: vi.fn(), succeeded: vi.fn() }
    const beginAttempt = vi.fn((_req: unknown, _username: string): PasswordAttempt => attempt)
    const app = express()
    app.use(express.json())
    app.use(
      '/account',
      createAccountRouter(asAlice, vi.fn<AccountDeleter>(), undefined, undefined, {
        beginAttempt,
        change,
        remove,
        waysIn,
      }),
    )
    app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const status = isHttpError(err) ? err.status : 500
      res.status(status).json(errorResponseBody(err, status))
    })
    return { app, beginAttempt }
  }
  const body = { current_password: 'old', new_password: 'new' }
  const busy = () =>
    vi.fn(async (_username: string, _askingToken: string, _run: unknown): Promise<never> => {
      throw httpError(503, WAYS_IN_BUSY_ERROR)
    })

  test('answers the new session token', async () => {
    const change = vi.fn<PasswordChanger>(async (_user, _body, begin) => {
      begin()
      return { ok: true, token: 'new-session' }
    })
    const { app, beginAttempt } = buildPasswordApp(change)
    const res = await supertest(app)
      .post('/account/password')
      .set('Authorization', 'Bearer old-session')
      .send(body)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ success: true, token: 'new-session' })
    expect(change).toHaveBeenCalledWith('alice', body, expect.any(Function), 'old-session')
    expect(beginAttempt).toHaveBeenCalledWith(expect.anything(), 'alice')
  })

  test.each([
    [{ error: 'wrong_password', ok: false } as const, 401, WRONG_CURRENT_PASSWORD_ERROR],
    [{ error: 'no_password', ok: false } as const, 409, NO_PASSWORD_TO_CHANGE_ERROR],
    [{ error: 'no_account', ok: false } as const, 409, NO_ACCOUNT_RECORD_ERROR],
    [{ error: 'passwords_off', ok: false } as const, 409, PASSWORD_CHANGE_OFF_ERROR],
    [{ error: 'signed_out', ok: false, saved: false } as const, 401, SIGNED_OUT_ERROR],
    [{ error: 'signed_out', ok: false, saved: true } as const, 401, PASSWORD_CHANGED_SIGNED_OUT_ERROR],
  ])('maps %o to %i', async (result, status, error) => {
    const { app } = buildPasswordApp(async () => result)
    const res = await supertest(app).post('/account/password').send(body)

    expect(res.status).toBe(status)
    expect(res.body).toEqual({ error, success: false })
  })

  test('changes nothing when another change does not finish in time', async () => {
    const change = vi.fn<PasswordChanger>()
    const changeSignedIn = busy()
    const { app } = buildPasswordApp(change, undefined, { changeSignedIn })
    const res = await supertest(app)
      .post('/account/password')
      .set('Authorization', 'Bearer old-session')
      .send(body)

    expect(res.status).toBe(503)
    expect(res.body).toEqual({ error: WAYS_IN_BUSY_ERROR, success: false })
    expect(changeSignedIn).toHaveBeenCalledExactlyOnceWith('alice', 'old-session', expect.any(Function))
    expect(change).not.toHaveBeenCalled()
  })

  describe('DELETE', () => {
    const removal = { current_password: 'old' }

    test('removes nothing when another change does not finish in time', async () => {
      const remove = vi.fn<PasswordRemover>()
      const changeSignedIn = busy()
      const { app } = buildPasswordApp(vi.fn<PasswordChanger>(), remove, { changeSignedIn })
      const res = await supertest(app)
        .delete('/account/password')
        .set('Authorization', 'Bearer old-session')
        .send(removal)

      expect(res.status).toBe(503)
      expect(res.body).toEqual({ error: WAYS_IN_BUSY_ERROR, success: false })
      expect(changeSignedIn).toHaveBeenCalledExactlyOnceWith('alice', 'old-session', expect.any(Function))
      expect(remove).not.toHaveBeenCalled()
    })

    test('answers the new session token', async () => {
      const remove = vi.fn<PasswordRemover>(async (_user, _body, begin) => {
        begin()
        return { ok: true, token: 'new-session' }
      })
      const { app, beginAttempt } = buildPasswordApp(vi.fn<PasswordChanger>(), remove)
      const res = await supertest(app)
        .delete('/account/password')
        .set('Authorization', 'Bearer old-session')
        .send(removal)

      expect(res.status).toBe(200)
      expect(res.body).toEqual({ success: true, token: 'new-session' })
      expect(remove).toHaveBeenCalledWith('alice', removal, expect.any(Function), 'old-session')
      expect(beginAttempt).toHaveBeenCalledWith(expect.anything(), 'alice')
    })

    test.each([
      [{ error: 'wrong_password', ok: false } as const, 401, WRONG_CURRENT_PASSWORD_ERROR],
      [{ error: 'no_password', ok: false } as const, 409, NO_PASSWORD_TO_REMOVE_ERROR],
      [{ error: 'no_account', ok: false } as const, 409, NO_ACCOUNT_RECORD_ERROR],
      [{ error: 'only_way_in', ok: false } as const, 409, ONLY_WAY_IN_ERROR],
      [{ error: 'signed_out', ok: false, saved: false } as const, 401, SIGNED_OUT_ERROR],
      [{ error: 'signed_out', ok: false, saved: true } as const, 401, PASSWORD_REMOVED_SIGNED_OUT_ERROR],
    ])('maps %o to %i', async (result, status, error) => {
      const { app } = buildPasswordApp(vi.fn<PasswordChanger>(), async () => result)
      const res = await supertest(app).delete('/account/password').send(removal)

      expect(res.status).toBe(status)
      expect(res.body).toEqual({ error, success: false })
    })

    test('too many failed logins answer 429', async () => {
      const { app } = buildPasswordApp(vi.fn<PasswordChanger>(), async () => ({
        error: 'rate_limited',
        ok: false,
        retry_after_seconds: 7,
      }))
      const res = await supertest(app).delete('/account/password').send(removal)
      expect(res.status).toBe(429)
      expect(res.headers['retry-after']).toBe('7')
    })

    test('refuses an API token without trying', async () => {
      const remove = vi.fn<PasswordRemover>()
      const { app } = buildPasswordApp(vi.fn<PasswordChanger>(), remove)
      const res = await supertest(app)
        .delete('/account/password')
        .set('Authorization', 'Bearer aur_pat_anything')
        .send(removal)
      expect(res.status).toBe(403)
      expect(remove).not.toHaveBeenCalled()
    })
  })

  test('too many failed logins answer 429 with Retry-After', async () => {
    const { app } = buildPasswordApp(async () => ({
      error: 'rate_limited',
      ok: false,
      retry_after_seconds: 42,
    }))
    const res = await supertest(app).post('/account/password').send(body)

    expect(res.status).toBe(429)
    expect(res.headers['retry-after']).toBe('42')
  })

  test('refuses an API token without trying the change', async () => {
    const change = vi.fn<PasswordChanger>()
    const { app } = buildPasswordApp(change)
    const res = await supertest(app)
      .post('/account/password')
      .set('Authorization', 'Bearer aur_pat_anything')
      .send(body)

    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: SESSION_ONLY_MESSAGE, success: false })
    expect(change).not.toHaveBeenCalled()
  })

  test('400 without a new password', async () => {
    const change = vi.fn<PasswordChanger>()
    const res = await supertest(buildPasswordApp(change).app)
      .post('/account/password')
      .send({ current_password: 'old', new_password: '' })

    expect(res.status).toBe(400)
    expect(change).not.toHaveBeenCalled()
  })
})
