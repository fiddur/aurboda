import type { Client } from 'pg'

/**
 * Mocked deps verify status-code selection, auth gating, JSON parsing, and
 * that the router never echoes raw verifier errors back to clients.
 */
import express, { type RequestHandler } from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { CentralDb, SignupMode } from '../services/central-db.ts'
import type { InvitationAuth, InvitationValidationResult } from '../services/invitation.ts'
import type { SessionConfirmations } from '../services/session-confirmations.ts'
import type { WayInNotifier } from '../services/way-in-notices.ts'
import type { WebAuthnService } from '../services/webauthn.ts'

import * as dbIndex from '../db/index.ts'
import * as webauthnDb from '../db/webauthn.ts'
import { errorResponseBody, httpError, isHttpError } from '../http-error.ts'
import { createSignupBudget, RATE_LIMITS, type SignupBudget } from '../services/rate-limit.ts'
import { createWaysIn, WAYS_IN_BUSY_ERROR, type WaysIn } from '../services/ways-in.ts'
import { createTestConfirmations } from '../test/confirmations.ts'
import { createWebAuthnRouter } from './webauthn-router.ts'

vi.mock('../db/index.ts', async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>
  return {
    ...orig,
    dropUserDb: vi.fn().mockResolvedValue(undefined),
    makeNewUserDb: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
    upsertUserSettings: vi.fn().mockResolvedValue({}),
  }
})

vi.mock('../db/webauthn.ts', async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>
  return {
    ...orig,
    insertWebAuthnCredential: vi.fn().mockResolvedValue(undefined),
  }
})

const buildApp = (
  webAuthn: Partial<WebAuthnService>,
  options: {
    centralDb?: Partial<CentralDb>
    confirmations?: SessionConfirmations
    authenticatedUser?: string | null
    invitation?: InvitationValidationResult
    loginMethods?: number
    now?: () => Date
    recordPasskeyCount?: (username: string) => Promise<void>
    signupBudget?: SignupBudget
    wayInChanged?: WayInNotifier
    waysIn?: Pick<WaysIn, 'changeSignedIn'>
  } = {},
) => {
  const app = express()
  app.use(express.json())
  const authMiddleware: RequestHandler = (req, _res, next) => {
    if (options.authenticatedUser !== undefined && options.authenticatedUser !== null) {
      req.user = options.authenticatedUser
    }
    if (options.authenticatedUser === null) {
      // Unauthenticated for routes that require auth
      return next(new Error('Unauthorized'))
    }
    next()
  }
  app.use(
    '/webauthn',
    createWebAuthnRouter({
      authMiddleware,
      centralDb: {
        deleteUserAccount: vi.fn(async () => true),
        ensureUserAccount: vi.fn(async () => true),
        getServerSetting: vi.fn(async () => null),
        getSignupMode: vi.fn(async () => 'open'),
        isAdmin: vi.fn(async () => false),
        isUsernameDeleted: vi.fn(async () => false),
        setPasswordLogin: vi.fn(async () => true),
        ...options.centralDb,
      } as unknown as CentralDb,
      confirmations:
        options.confirmations ?? createTestConfirmations({ auth: { createToken: () => 'fake-token' } }),
      invitationAuth: {
        validateInvitationToken: vi.fn(async () => options.invitation ?? { valid: true }),
      } as unknown as InvitationAuth,
      loginMethods: options.loginMethods === undefined ? undefined : async () => options.loginMethods!,
      now: options.now,
      recordPasskeyCount: options.recordPasskeyCount,
      signupBudget: options.signupBudget ?? createSignupBudget(Date.now),
      userDb: {} as Client,
      wayInChanged: options.wayInChanged ?? (async () => {}),
      waysIn: options.waysIn ?? createWaysIn({ auth: { getUsernameFromToken: () => 'alice' } }),
      webAuthn: webAuthn as WebAuthnService,
    }),
  )
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = isHttpError(err) ? err.status : 500
    res.status(status).json(errorResponseBody(err, status))
  })
  return app
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('POST /webauthn/signup/options on an invite-only server', () => {
  const signupOptions = (invitation: InvitationValidationResult) => {
    const getSignupOptions = vi.fn(async () => ({ challenge: 's1' }) as never)
    const app = buildApp(
      { getSignupOptions },
      { centralDb: { getSignupMode: async () => 'invite_only' }, invitation },
    )
    return supertest(app).post('/webauthn/signup/options').send({ invitation: 'token', username: 'admin' })
  }

  test.each([
    [{ cancelled: true, valid: false }, 'This invitation has been cancelled'],
    [{ expired: true, valid: false }, 'Invitation has expired'],
    [{ valid: false }, 'Invalid invitation'],
  ])('403 for %o', async (invitation, error) => {
    const res = await signupOptions(invitation)
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error, options_json: '', success: false })
  })

  test('a valid invitation gets past the gate, to the username rule', async () => {
    const res = await signupOptions({ valid: true })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('This username is reserved')
  })
})

describe('POST /webauthn/auth/options', () => {
  test('returns options_json on success (no body required)', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      getAuthenticationOptions: vi.fn(async () => ({ challenge: 'c1' }) as never),
    }
    const app = buildApp(webAuthn)
    const res = await supertest(app).post('/webauthn/auth/options').send({})
    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(JSON.parse(res.body.options_json)).toEqual({ challenge: 'c1' })
  })
})

describe('POST /webauthn/auth/verify', () => {
  test('400 on invalid response_json', async () => {
    const app = buildApp({})
    const res = await supertest(app).post('/webauthn/auth/verify').send({ response_json: '{not-json' })
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ success: false, verified: false })
  })

  test('401 with generic message when verification fails', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifyAuthentication: vi.fn(async () => ({ verified: false })),
    }
    const app = buildApp(webAuthn)
    const res = await supertest(app).post('/webauthn/auth/verify').send({ response_json: '{}' })
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ error: 'Verification failed', success: false, verified: false })
  })

  test('401 with generic message when service throws — does not leak internal details', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifyAuthentication: vi.fn(async () => {
        throw new Error('attestation parsing failed: invalid CBOR at byte 17')
      }),
    }
    const app = buildApp(webAuthn)
    const res = await supertest(app).post('/webauthn/auth/verify').send({ response_json: '{}' })
    expect(res.status).toBe(401)
    expect(res.body.error).toBe('Verification failed')
    expect(JSON.stringify(res.body)).not.toContain('CBOR')
  })

  test('200 with token + username on success', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifyAuthentication: vi.fn(async () => ({ user: 'alice', verified: true })),
    }
    const confirmations = createTestConfirmations({ auth: { createToken: (user) => `token-for-${user}` } })
    const centralDb = { isAdmin: vi.fn(async () => true) }
    const app = buildApp(webAuthn, { centralDb, confirmations })
    const res = await supertest(app).post('/webauthn/auth/verify').send({ response_json: '{}' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      is_admin: true,
      success: true,
      token: 'token-for-alice',
      username: 'alice',
      verified: true,
    })
    expect(await confirmations.confirmedUntil('alice', res.body.token)).toBeInstanceOf(Date)
    // The response must not contain a refresh field — it was deliberately removed.
    expect(res.body).not.toHaveProperty('refresh')
  })

  test('the session counts from before the passkey was checked', async () => {
    const checkedFrom = Date.UTC(2026, 11, 25, 12)
    let clock = checkedFrom
    const createToken = vi.fn(() => 'fake-token')
    const app = buildApp(
      {
        verifyAuthentication: async () => {
          clock += 1000
          return { user: 'alice', verified: true }
        },
      },
      { confirmations: createTestConfirmations({ auth: { createToken } }), now: () => new Date(clock) },
    )
    const res = await supertest(app).post('/webauthn/auth/verify').send({ response_json: '{}' })
    expect(res.status).toBe(200)
    expect(createToken).toHaveBeenCalledExactlyOnceWith('alice', { issuedAt: new Date(checkedFrom) })
  })
})

describe('POST /webauthn/register/options (auth required)', () => {
  test('returns options_json for authenticated user', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      getRegistrationOptions: vi.fn(async () => ({ challenge: 'reg' }) as never),
    }
    const app = buildApp(webAuthn, { authenticatedUser: 'alice' })
    const res = await supertest(app).post('/webauthn/register/options').send({})
    expect(res.status).toBe(200)
    expect(webAuthn.getRegistrationOptions).toHaveBeenCalledWith('alice')
    expect(JSON.parse(res.body.options_json)).toEqual({ challenge: 'reg' })
  })
})

describe('POST /webauthn/register/verify', () => {
  test('400 on invalid response_json', async () => {
    const app = buildApp({}, { authenticatedUser: 'alice' })
    const res = await supertest(app).post('/webauthn/register/verify').send({ response_json: 'not-json' })
    expect(res.status).toBe(400)
  })

  test('200 on success returns credential_id', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifyRegistration: vi.fn(async () => ({ credentialId: 'cred-1', verified: true })),
    }
    const recordPasskeyCount = vi.fn(async () => {})
    const wayInChanged = vi.fn(async () => {})
    const app = buildApp(webAuthn, { authenticatedUser: 'alice', recordPasskeyCount, wayInChanged })
    const res = await supertest(app)
      .post('/webauthn/register/verify')
      .send({ nickname: 'Work laptop', response_json: '{}' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ credential_id: 'cred-1', success: true, verified: true })
    expect(recordPasskeyCount).toHaveBeenCalledWith('alice')
    expect(wayInChanged.mock.calls).toEqual([['alice', 'passkey_added', 'Work laptop']])
  })

  test('a passkey that is not verified tells nobody', async () => {
    const wayInChanged = vi.fn(async () => {})
    const app = buildApp(
      { verifyRegistration: vi.fn(async () => ({ verified: false })) },
      { authenticatedUser: 'alice', wayInChanged },
    )
    const res = await supertest(app).post('/webauthn/register/verify').send({ response_json: '{}' })
    expect(res.status).toBe(400)
    expect(wayInChanged).not.toHaveBeenCalled()
  })

  test('a failure to record the passkey count does not fail the registration', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifyRegistration: vi.fn(async () => ({ credentialId: 'cred-1', verified: true })),
    }
    const recordPasskeyCount = vi.fn(async () => {
      throw new Error('central db down')
    })
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    const app = buildApp(webAuthn, { authenticatedUser: 'alice', recordPasskeyCount })
    const res = await supertest(app).post('/webauthn/register/verify').send({ response_json: '{}' })
    expect(res.status).toBe(200)
  })

  test('400 with generic error when verification rejects', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifyRegistration: vi.fn(async () => ({ verified: false })),
    }
    const app = buildApp(webAuthn, { authenticatedUser: 'alice' })
    const res = await supertest(app).post('/webauthn/register/verify').send({ response_json: '{}' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Verification failed')
  })
})

describe('GET /webauthn/credentials', () => {
  test("returns the user's credentials", async () => {
    const webAuthn: Partial<WebAuthnService> = {
      listCredentials: vi.fn(async () => [
        {
          backed_up: true,
          created_at: '2025-01-01T00:00:00.000Z',
          credential_id: 'cred-1',
          device_type: 'multiDevice',
          last_used_at: null,
          nickname: 'Phone',
          transports: ['internal'],
        },
      ]),
    }
    const app = buildApp(webAuthn, { authenticatedUser: 'alice' })
    const res = await supertest(app).get('/webauthn/credentials')
    expect(res.status).toBe(200)
    expect(res.body.credentials).toHaveLength(1)
    expect(webAuthn.listCredentials).toHaveBeenCalledWith('alice')
  })
})

describe('POST /webauthn/signup/options', () => {
  test('400 on an invitation too long to be one, which would be kept for the second step', async () => {
    const getSignupOptions = vi.fn(async () => ({ challenge: 's1' }) as never)
    const res = await supertest(buildApp({ getSignupOptions }))
      .post('/webauthn/signup/options')
      .send({ invitation: 'x'.repeat(513), username: 'alice' })
    expect(res.status).toBe(400)
    expect(getSignupOptions).not.toHaveBeenCalled()
  })

  test('403 when signup is closed', async () => {
    const app = buildApp({}, { centralDb: { getSignupMode: vi.fn(async (): Promise<'closed'> => 'closed') } })
    const res = await supertest(app).post('/webauthn/signup/options').send({ username: 'alice' })
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/closed/i)
  })

  test('403 when invite_only and no invitation provided', async () => {
    const app = buildApp(
      {},
      { centralDb: { getSignupMode: vi.fn(async (): Promise<'invite_only'> => 'invite_only') } },
    )
    const res = await supertest(app).post('/webauthn/signup/options').send({ username: 'alice' })
    expect(res.status).toBe(403)
  })

  test('400 when username is invalid', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      getSignupOptions: vi.fn(async () => ({ challenge: 'c' }) as never),
    }
    const app = buildApp(webAuthn, {
      centralDb: { getSignupMode: vi.fn(async (): Promise<'open'> => 'open') },
    })
    const res = await supertest(app).post('/webauthn/signup/options').send({ username: 'A!' })
    expect(res.status).toBe(400)
    expect(webAuthn.getSignupOptions).not.toHaveBeenCalled()
  })

  test('400 when username is reserved', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      getSignupOptions: vi.fn(async () => ({ challenge: 'c' }) as never),
    }
    const app = buildApp(webAuthn, {
      centralDb: { getSignupMode: vi.fn(async (): Promise<'open'> => 'open') },
    })
    const res = await supertest(app).post('/webauthn/signup/options').send({ username: 'admin' })
    expect(res.status).toBe(400)
    expect(webAuthn.getSignupOptions).not.toHaveBeenCalled()
  })

  test('409 when username already exists', async () => {
    vi.mocked(dbIndex.query).mockResolvedValue({ rowCount: 1, rows: [{ usename: 'alice' }] } as never)
    const webAuthn: Partial<WebAuthnService> = {
      getSignupOptions: vi.fn(async () => ({ challenge: 'c' }) as never),
    }
    const app = buildApp(webAuthn, {
      centralDb: { getSignupMode: vi.fn(async (): Promise<'open'> => 'open') },
    })
    const res = await supertest(app).post('/webauthn/signup/options').send({ username: 'alice' })
    expect(res.status).toBe(409)
    expect(webAuthn.getSignupOptions).not.toHaveBeenCalled()
  })

  test('409 for the name of a deleted account, like a taken one', async () => {
    vi.mocked(dbIndex.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)
    const webAuthn: Partial<WebAuthnService> = {
      getSignupOptions: vi.fn(async () => ({ challenge: 'c' }) as never),
    }
    const app = buildApp(webAuthn, {
      centralDb: {
        getSignupMode: vi.fn(async (): Promise<'open'> => 'open'),
        isUsernameDeleted: vi.fn(async (name: string) => name === 'gone'),
      },
    })
    const res = await supertest(app).post('/webauthn/signup/options').send({ username: 'gone' })
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('Username already exists')
    expect(webAuthn.getSignupOptions).not.toHaveBeenCalled()
  })

  test('200 with options_json on success', async () => {
    vi.mocked(dbIndex.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)
    const webAuthn: Partial<WebAuthnService> = {
      getSignupOptions: vi.fn(async () => ({ challenge: 'sign-c' }) as never),
    }
    const app = buildApp(webAuthn, {
      centralDb: { getSignupMode: vi.fn(async (): Promise<'open'> => 'open') },
    })
    const res = await supertest(app)
      .post('/webauthn/signup/options')
      .send({ invitation: 'invitation-1', username: 'alice' })
    expect(res.status).toBe(200)
    expect(JSON.parse(res.body.options_json)).toEqual({ challenge: 'sign-c' })
    expect(webAuthn.getSignupOptions).toHaveBeenCalledWith('alice', expect.any(String), 'invitation-1')
  })
})

const verifiedSignup = (): Partial<WebAuthnService> => ({
  verifySignup: vi.fn(async () => ({
    credential: {
      backedUp: false,
      counter: 0,
      credentialId: 'cred-x',
      deviceType: 'singleDevice' as const,
      publicKey: Buffer.from([1]),
      transports: [],
    },
    userHandleUuid: '55555555-5555-5555-5555-555555555555',
    verified: true,
  })),
})

describe('POST /webauthn/signup/verify', () => {
  test('400 on invalid response_json', async () => {
    const app = buildApp({})
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ username: 'alice', response_json: 'nope' })
    expect(res.status).toBe(400)
  })

  test('400 with generic message when service rejects', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifySignup: vi.fn(async () => ({ verified: false })),
    }
    const app = buildApp(webAuthn)
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ username: 'alice', response_json: '{}' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('Verification failed')
  })

  test.each<[string, SignupMode, string | undefined, InvitationValidationResult, string]>([
    [
      'the invitation was cancelled',
      'invite_only',
      'token',
      { cancelled: true, valid: false },
      'This invitation has been cancelled',
    ],
    ['signup was closed', 'closed', 'token', { valid: true }, 'Signup is currently closed'],
    [
      'an open server became invite-only',
      'invite_only',
      undefined,
      { valid: true },
      'An invitation is required to sign up',
    ],
  ])('403 and nothing stored when %s after options', async (_name, mode, invitation, validation, error) => {
    const insertHandle = vi.fn(async () => {})
    const app = buildApp(
      {
        verifySignup: vi.fn(async () => ({
          ...(await verifiedSignup().verifySignup!('alice', {} as never)),
          invitation,
        })),
      },
      {
        centralDb: { getSignupMode: async () => mode, insertWebAuthnUserHandle: insertHandle },
        invitation: validation,
      },
    )
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ response_json: '{}', username: 'alice' })

    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error, success: false, verified: true })
    expect(insertHandle).not.toHaveBeenCalled()
    expect(dbIndex.makeNewUserDb).not.toHaveBeenCalled()
  })

  test('409 when the name was reserved by a deletion between options and verify', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifySignup: vi.fn(async () => ({
        credential: {
          backedUp: true,
          counter: 0,
          credentialId: 'cred-1',
          deviceType: 'multiDevice',
          publicKey: Buffer.from([1]),
          transports: ['internal'],
        },
        userHandleUuid: '11111111-1111-1111-1111-111111111111',
        verified: true,
      })),
    }
    const insertHandle = vi.fn(async () => {})
    const app = buildApp(webAuthn, {
      centralDb: { insertWebAuthnUserHandle: insertHandle, isUsernameDeleted: vi.fn(async () => true) },
    })
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ username: 'alice', response_json: '{}' })

    expect(res.status).toBe(409)
    expect(insertHandle).not.toHaveBeenCalled()
    expect(dbIndex.makeNewUserDb).not.toHaveBeenCalled()
  })

  test('409 without touching the existing user when the role exists at verify time', async () => {
    vi.mocked(dbIndex.query).mockResolvedValueOnce({ rowCount: 1, rows: [{ usename: 'alice' }] } as never)
    const insertHandle = vi.fn(async () => {})
    const app = buildApp(verifiedSignup(), { centralDb: { insertWebAuthnUserHandle: insertHandle } })
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ username: 'alice', response_json: '{}' })

    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'Username already exists', verified: true })
    expect(insertHandle).not.toHaveBeenCalled()
    expect(dbIndex.makeNewUserDb).not.toHaveBeenCalled()
    expect(dbIndex.dropUserDb).not.toHaveBeenCalled()
  })

  test('409 and no drop when CREATE USER finds the role already there (42710)', async () => {
    vi.mocked(dbIndex.makeNewUserDb).mockRejectedValueOnce(
      Object.assign(new Error('role "erin" already exists'), { code: '42710' }),
    )
    const deleteHandle = vi.fn(async () => {})
    const deleteUserAccount = vi.fn(async () => true)
    const app = buildApp(verifiedSignup(), {
      centralDb: {
        deleteUserAccount,
        deleteWebAuthnUserHandle: deleteHandle,
        insertWebAuthnUserHandle: vi.fn(async () => {}),
      },
    })
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ username: 'erin', response_json: '{}' })

    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'Username already exists', verified: true })
    expect(dbIndex.dropUserDb).not.toHaveBeenCalled()
    expect(deleteUserAccount).not.toHaveBeenCalled()
    expect(deleteHandle).toHaveBeenCalledWith('erin')
    expect(webauthnDb.insertWebAuthnCredential).not.toHaveBeenCalled()
  })

  test('200 happy path: token issued, no password ever leaves the server', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifySignup: vi.fn(async () => ({
        credential: {
          backedUp: true,
          counter: 0,
          credentialId: 'cred-1',
          deviceType: 'multiDevice',
          publicKey: Buffer.from([1]),
          transports: ['internal'],
        },
        userHandleUuid: '11111111-1111-1111-1111-111111111111',
        verified: true,
      })),
    }
    const insertHandle = vi.fn(async () => {})
    const addAdmin = vi.fn(async () => {})
    const ensureUserAccount = vi.fn(async () => true)
    const setPasswordLogin = vi.fn(async () => true)
    const recordPasskeyCount = vi.fn(async () => {})
    const wayInChanged = vi.fn(async () => {})
    const confirmations = createTestConfirmations({ auth: { createToken: () => 'fresh-token' } })
    const app = buildApp(webAuthn, {
      recordPasskeyCount,
      wayInChanged,
      confirmations,
      centralDb: {
        addAdmin,
        ensureUserAccount,
        getAdminCount: vi.fn(async () => 0),
        insertWebAuthnUserHandle: insertHandle,
        isAdmin: vi.fn(async () => false),
        setPasswordLogin,
      },
    })
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ username: 'alice', response_json: '{}' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      is_admin: true,
      success: true,
      token: 'fresh-token',
      username: 'alice',
      verified: true,
    })
    expect(await confirmations.confirmedUntil('alice', res.body.token)).toBeInstanceOf(Date)

    expect(insertHandle).toHaveBeenCalledWith('alice', '11111111-1111-1111-1111-111111111111')
    expect(dbIndex.makeNewUserDb).toHaveBeenCalledWith(expect.anything(), 'alice', expect.any(String))
    expect(webauthnDb.insertWebAuthnCredential).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ credentialId: 'cred-1' }),
    )
    // The wire payload must not include the random password we generated.
    expect(JSON.stringify(res.body)).not.toMatch(/password/i)
    expect(recordPasskeyCount).toHaveBeenCalledWith('alice')
    expect(wayInChanged).not.toHaveBeenCalled()
    expect(addAdmin).toHaveBeenCalledWith('alice')
    expect(ensureUserAccount).toHaveBeenCalledWith('alice', {
      createdAt: expect.any(Date),
      plan: null,
      preExisting: false,
      trialEndsAt: null,
    })
    expect(setPasswordLogin).toHaveBeenCalledWith('alice', false)
  })

  test('still signs up when marking the password unused fails', async () => {
    const setPasswordLogin = vi.fn(async () => {
      throw new Error('central db down')
    })
    const app = buildApp(verifiedSignup(), {
      centralDb: {
        addAdmin: vi.fn(async () => {}),
        getAdminCount: vi.fn(async () => 1),
        insertWebAuthnUserHandle: vi.fn(async () => {}),
        setPasswordLogin,
      },
    })
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ response_json: '{}', username: 'ada' })

    expect(res.status).toBe(200)
    expect(setPasswordLogin).toHaveBeenCalledWith('ada', false)
  })

  test('does not mark the password unused when the signup rolls back', async () => {
    vi.mocked(webauthnDb.insertWebAuthnCredential).mockRejectedValueOnce(new Error('boom'))
    const setPasswordLogin = vi.fn(async () => true)
    const app = buildApp(verifiedSignup(), {
      centralDb: {
        deleteWebAuthnUserHandle: vi.fn(async () => {}),
        insertWebAuthnUserHandle: vi.fn(async () => {}),
        setPasswordLogin,
      },
    })
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ response_json: '{}', username: 'ada' })

    expect(res.status).toBe(500)
    expect(setPasswordLogin).not.toHaveBeenCalled()
  })

  test('stores the optional display name and email once the account exists', async () => {
    const setUserEmail = vi.fn(async () => ({}) as never)
    const app = buildApp(verifiedSignup(), {
      centralDb: {
        addAdmin: vi.fn(async () => {}),
        getAdminCount: vi.fn(async () => 1),
        insertWebAuthnUserHandle: vi.fn(async () => {}),
        setUserEmail,
      },
    })
    const res = await supertest(app).post('/webauthn/signup/verify').send({
      display_name: ' Ada ',
      email: 'Ada@Example.com',
      response_json: '{}',
      username: 'ada',
    })

    expect(res.status).toBe(200)
    expect(dbIndex.upsertUserSettings).toHaveBeenCalledWith('ada', { display_name: 'Ada' })
    expect(setUserEmail).toHaveBeenCalledWith('ada', 'Ada@Example.com', expect.any(Date))
  })

  test('400 on a malformed email, before verifying anything', async () => {
    const webAuthn = verifiedSignup()
    const res = await supertest(buildApp(webAuthn))
      .post('/webauthn/signup/verify')
      .send({ email: 'not-an-email', response_json: '{}', username: 'ada' })

    expect(res.status).toBe(400)
    expect(res.body.details).toEqual({ email: ['Not a valid email address'] })
    expect(webAuthn.verifySignup).not.toHaveBeenCalled()
    expect(dbIndex.makeNewUserDb).not.toHaveBeenCalled()
  })

  test('rolls back when credential persistence fails', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifySignup: vi.fn(async () => ({
        credential: {
          backedUp: false,
          counter: 0,
          credentialId: 'cred-2',
          deviceType: 'singleDevice',
          publicKey: Buffer.from([1]),
          transports: [],
        },
        userHandleUuid: '22222222-2222-2222-2222-222222222222',
        verified: true,
      })),
    }
    vi.mocked(webauthnDb.insertWebAuthnCredential).mockRejectedValueOnce(new Error('boom'))

    const insertHandle = vi.fn(async () => {})
    const deleteHandle = vi.fn(async () => {})
    const deleteUserAccount = vi.fn(async () => true)
    const app = buildApp(webAuthn, {
      centralDb: {
        getAdminCount: vi.fn(async () => 1),
        insertWebAuthnUserHandle: insertHandle,
        deleteUserAccount,
        deleteWebAuthnUserHandle: deleteHandle,
        isAdmin: vi.fn(async () => false),
      },
    })
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ username: 'bob', response_json: '{}' })

    expect(res.status).toBe(500)
    expect(dbIndex.dropUserDb).toHaveBeenCalledWith(expect.anything(), 'bob')
    expect(deleteHandle).toHaveBeenCalledWith('bob')
    expect(deleteUserAccount).toHaveBeenCalledWith('bob')
  })

  test('spends the budget of new accounts only on an account that stays', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifySignup: vi.fn(async () => ({
        credential: {
          backedUp: false,
          counter: 0,
          credentialId: 'cred-5',
          deviceType: 'singleDevice',
          publicKey: Buffer.from([1]),
          transports: [],
        },
        userHandleUuid: '55555555-5555-5555-5555-555555555555',
        verified: true,
      })),
    }
    const signupBudget = createSignupBudget(() => 0)
    for (let i = 1; i < RATE_LIMITS.signups_total.capacity; i++) signupBudget.take()
    const insertHandle = vi.fn(async () => {})
    const app = buildApp(webAuthn, {
      centralDb: {
        deleteWebAuthnUserHandle: vi.fn(async () => {}),
        getAdminCount: vi.fn(async () => 1),
        getAdmins: vi.fn(async () => []),
        insertWebAuthnUserHandle: insertHandle,
      },
      signupBudget,
    })
    const signup = () =>
      supertest(app).post('/webauthn/signup/verify').send({ response_json: '{}', username: 'dora' })

    insertHandle.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }))
    expect((await signup()).status).toBe(409)
    vi.mocked(dbIndex.makeNewUserDb).mockRejectedValueOnce(new Error('disk full'))
    expect((await signup()).status).toBe(500)
    vi.mocked(webauthnDb.insertWebAuthnCredential).mockRejectedValueOnce(new Error('disk full'))
    expect((await signup()).status).toBe(500)
    expect((await signup()).status).toBe(200)

    insertHandle.mockClear()
    vi.mocked(dbIndex.dropUserDb).mockClear()
    const refused = await signup()
    expect(refused.status).toBe(429)
    expect(refused.headers['retry-after']).toBe('120')
    expect(refused.body).toEqual({
      error: 'Signups are temporarily limited. Try again in 120 seconds.',
      success: false,
    })
    expect(insertHandle).not.toHaveBeenCalled()
    expect(dbIndex.dropUserDb).not.toHaveBeenCalled()
  })

  test('rolls back when makeNewUserDb fails (drops potentially partial role + DB)', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifySignup: vi.fn(async () => ({
        credential: {
          backedUp: false,
          counter: 0,
          credentialId: 'cred-3',
          deviceType: 'singleDevice',
          publicKey: Buffer.from([1]),
          transports: [],
        },
        userHandleUuid: '33333333-3333-3333-3333-333333333333',
        verified: true,
      })),
    }
    vi.mocked(dbIndex.makeNewUserDb).mockRejectedValueOnce(new Error('disk full'))

    const insertHandle = vi.fn(async () => {})
    const deleteHandle = vi.fn(async () => {})
    const app = buildApp(webAuthn, {
      centralDb: {
        getAdminCount: vi.fn(async () => 1),
        insertWebAuthnUserHandle: insertHandle,
        deleteWebAuthnUserHandle: deleteHandle,
        isAdmin: vi.fn(async () => false),
      },
    })
    const res = await supertest(app)
      .post('/webauthn/signup/verify')
      .send({ username: 'carol', response_json: '{}' })

    expect(res.status).toBe(500)
    // Both rollback steps must run, in case makeNewUserDb partially succeeded.
    expect(dbIndex.dropUserDb).toHaveBeenCalledWith(expect.anything(), 'carol')
    expect(deleteHandle).toHaveBeenCalledWith('carol')
    expect(webauthnDb.insertWebAuthnCredential).not.toHaveBeenCalled()
  })

  test('insert-handle 23505 → 409, other errors → 500', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      verifySignup: vi.fn(async () => ({
        credential: {
          backedUp: false,
          counter: 0,
          credentialId: 'cred-4',
          deviceType: 'singleDevice',
          publicKey: Buffer.from([1]),
          transports: [],
        },
        userHandleUuid: '44444444-4444-4444-4444-444444444444',
        verified: true,
      })),
    }
    const conflictErr: Error & { code?: string } = new Error('duplicate key')
    conflictErr.code = '23505'

    const app1 = buildApp(webAuthn, {
      centralDb: {
        insertWebAuthnUserHandle: vi.fn(async () => {
          throw conflictErr
        }),
        isAdmin: vi.fn(async () => false),
      },
    })
    const res1 = await supertest(app1)
      .post('/webauthn/signup/verify')
      .send({ username: 'dave', response_json: '{}' })
    expect(res1.status).toBe(409)
    expect(res1.body.verified).toBe(true) // verification did succeed; only persist collided
    expect(dbIndex.makeNewUserDb).not.toHaveBeenCalled()

    const app2 = buildApp(webAuthn, {
      centralDb: {
        insertWebAuthnUserHandle: vi.fn(async () => {
          throw new Error('connection lost')
        }),
        isAdmin: vi.fn(async () => false),
      },
    })
    const res2 = await supertest(app2)
      .post('/webauthn/signup/verify')
      .send({ username: 'dave', response_json: '{}' })
    expect(res2.status).toBe(500)
  })
})

describe('PATCH /webauthn/credentials/:id', () => {
  test('404 when not found', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      renameCredential: vi.fn(async () => false),
    }
    const app = buildApp(webAuthn, { authenticatedUser: 'alice' })
    const res = await supertest(app).patch('/webauthn/credentials/missing').send({ nickname: 'New' })
    expect(res.status).toBe(404)
  })

  test('200 on success', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      renameCredential: vi.fn(async () => true),
    }
    const app = buildApp(webAuthn, { authenticatedUser: 'alice' })
    const res = await supertest(app).patch('/webauthn/credentials/cred-1').send({ nickname: 'New' })
    expect(res.status).toBe(200)
    expect(webAuthn.renameCredential).toHaveBeenCalledWith('alice', 'cred-1', 'New')
  })
})

describe('DELETE /webauthn/credentials/:id', () => {
  test('404 when not found', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      deleteCredential: vi.fn(async () => true),
      listCredentials: vi.fn(async () => [{ credential_id: 'cred-1' }] as never),
    }
    const wayInChanged = vi.fn(async () => {})
    const app = buildApp(webAuthn, { authenticatedUser: 'alice', loginMethods: 1, wayInChanged })
    const res = await supertest(app).delete('/webauthn/credentials/missing')
    expect(res.status).toBe(404)
    expect(webAuthn.deleteCredential).not.toHaveBeenCalled()
    expect(wayInChanged).not.toHaveBeenCalled()
  })

  test('404 when it is gone by the time it is deleted', async () => {
    const wayInChanged = vi.fn(async () => {})
    const app = buildApp(
      {
        deleteCredential: vi.fn(async () => false),
        listCredentials: vi.fn(async () => [{ credential_id: 'cred-1' }] as never),
      },
      { authenticatedUser: 'alice', wayInChanged },
    )
    const res = await supertest(app).delete('/webauthn/credentials/cred-1')
    expect(res.status).toBe(404)
    expect(wayInChanged).not.toHaveBeenCalled()
  })

  test('200 on success', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      deleteCredential: vi.fn(async () => true),
      listCredentials: vi.fn(async () => [{ credential_id: 'cred-1', nickname: 'Old phone' }] as never),
    }
    const recordPasskeyCount = vi.fn(async () => {})
    const wayInChanged = vi.fn(async () => {})
    const app = buildApp(webAuthn, { authenticatedUser: 'alice', recordPasskeyCount, wayInChanged })
    const res = await supertest(app).delete('/webauthn/credentials/cred-1')
    expect(res.status).toBe(200)
    expect(recordPasskeyCount).toHaveBeenCalledWith('alice')
    expect(wayInChanged.mock.calls).toEqual([['alice', 'passkey_deleted', 'Old phone']])
  })

  test('503 without deleting when another change does not finish in time', async () => {
    const deleteCredential = vi.fn(async () => true)
    const changeSignedIn = vi.fn(
      async (_username: string, _askingToken: string, _run: unknown): Promise<never> => {
        throw httpError(503, WAYS_IN_BUSY_ERROR)
      },
    )
    const app = buildApp({ deleteCredential }, { authenticatedUser: 'alice', waysIn: { changeSignedIn } })
    const res = await supertest(app)
      .delete('/webauthn/credentials/cred-1')
      .set('Authorization', 'Bearer a-session')
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ error: WAYS_IN_BUSY_ERROR, success: false })
    expect(changeSignedIn).toHaveBeenCalledExactlyOnceWith('alice', 'a-session', expect.any(Function))
    expect(deleteCredential).not.toHaveBeenCalled()
  })

  test('409 when it is the last way to log in', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      deleteCredential: vi.fn(async () => true),
      listCredentials: vi.fn(async () => [{ credential_id: 'cred-1' }] as never),
    }
    const app = buildApp(webAuthn, { authenticatedUser: 'alice', loginMethods: 1 })
    const res = await supertest(app).delete('/webauthn/credentials/cred-1')
    expect(res.status).toBe(409)
    expect(webAuthn.deleteCredential).not.toHaveBeenCalled()
  })

  test('deletes when another way to log in is left', async () => {
    const webAuthn: Partial<WebAuthnService> = {
      deleteCredential: vi.fn(async () => true),
      listCredentials: vi.fn(async () => [{ credential_id: 'cred-1' }] as never),
    }
    const app = buildApp(webAuthn, { authenticatedUser: 'alice', loginMethods: 2 })
    const res = await supertest(app).delete('/webauthn/credentials/cred-1')
    expect(res.status).toBe(200)
  })
})
