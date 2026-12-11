import express, { json, type NextFunction, type Request, type Response } from 'express'
import request from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { ReadOnlyRefusal } from '../../services/account-gate.ts'
import type { HealthBridgeCentralApi, HealthBridgeDeviceOwner } from '../../services/central-health-bridge.ts'
import type { AnyMiddleware } from '../../typed-router.ts'
import type { HealthBridgeIngestDeps } from './ingest.ts'

import { createRateLimits, mountRateLimits } from '../../api/rate-limit-middleware.ts'
import { hashDeviceCredential } from '../../services/health-bridge-pairing.ts'
import { createTokenBucketLimiter, RATE_LIMITS } from '../../services/rate-limit.ts'
import {
  createHealthBridgeRouter,
  healthBridgeBatchBodyErrors,
  healthBridgeProtocolBodyErrors,
  MAX_REDEEM_BODY_BYTES,
} from './router.ts'
import { batch, sleepSession } from './test-fixtures.ts'

const CREDENTIAL = `hb_${'b'.repeat(43)}`
const DEVICE_ID = '0b6c1f0e-3f7e-4a43-9a51-3c1d7d1f2a10'
const RECEIVER_URL = 'https://aurboda.example/api/health-bridge/v1/batches'
const CLIENT = '203.0.113.7'

const redeemBody = {
  device_credential: CREDENTIAL,
  installation_id: '6f1c2a4b-9d3e-4f5a-8b7c-1d2e3f4a5b6c',
  invitation_secret: 'hbi_synthetic-secret-for-tests-only',
  platform: 'ios',
}

const fakeCentralDb = (overrides: Partial<HealthBridgeCentralApi> = {}): HealthBridgeCentralApi => ({
  createHealthBridgeInvitationWithinLimit: vi.fn(async () => ({
    expires_at: new Date(),
    id: 'inv',
    username: 'alice',
  })),
  deleteHealthBridgeDevice: vi.fn(async (_user: string, id: string) =>
    id === DEVICE_ID ? { id, name: 'iPhone' } : null,
  ),
  findHealthBridgeDeviceByCredentialHash: vi.fn(
    async (hash: string): Promise<HealthBridgeDeviceOwner | null> =>
      hash === hashDeviceCredential(CREDENTIAL)
        ? {
            id: DEVICE_ID,
            installation_hash: 'h'.repeat(64),
            last_used_at: new Date(),
            sleep_reset_epoch: 5,
            username: 'alice',
          }
        : null,
  ),
  listHealthBridgeDevices: vi.fn(async () => [
    {
      id: DEVICE_ID,
      last_used_at: null,
      name: 'iPhone',
      paired_at: new Date('2026-12-10T16:00:00Z'),
      platform: 'ios',
    },
  ]),
  redeemHealthBridgeInvitation: vi.fn(async () => ({
    label: 'Aurboda (aurboda.example)',
    ok: true as const,
    receiver_url: RECEIVER_URL,
    username: 'alice',
  })),
  setHealthBridgeSleepResetEpoch: vi.fn(async () => {}),
  touchHealthBridgeDevice: vi.fn(async () => {}),
  ...overrides,
})

const fakeIngest = (
  overrides: Partial<HealthBridgeIngestDeps> = {},
): Omit<HealthBridgeIngestDeps, 'log'> => ({
  deleteHealthBridgeStreamSamples: vi.fn(async () => 0),
  deleteRawRecords: vi.fn(async () => 0),
  deleteTimeSeriesPoints: vi.fn(async () => 0),
  enqueueCalorieComputation: vi.fn(async () => {}),
  findEquivalentsInSource: vi.fn(async () => new Set<string>()),
  getCustomMetrics: vi.fn(async () => []),
  getHealthBridgeStreamSamples: vi.fn(async () => []),
  getRawDailyTotals: vi.fn(async () => []),
  getRawRecordsByExternalIds: vi.fn(async () => new Map()),
  getSettings: vi.fn(async () => ({})),
  getUserTimezone: vi.fn(async () => 'UTC'),
  insertActivities: vi.fn(async () => {}),
  insertRawRecords: vi.fn(async () => {}),
  insertTimeSeriesSkippingEqual: vi.fn(async () => {}),
  loadMetricCatalog: vi.fn(() => ({ entries: [], groups: [], version: 'test' })),
  processDailyAggregates: vi.fn(async () => undefined),
  setSleepResetEpoch: vi.fn(async () => {}),
  softDeleteActivitiesByExternalIds: vi.fn(async () => 0),
  softDeleteSourceSleepsInSpan: vi.fn(async () => 0),
  upsertHealthBridgeStreamSamples: vi.fn(async () => {}),
  upsertUserSettings: vi.fn(async () => ({})),
  writeCatalogMetrics: vi.fn(async () => ({ result: undefined })),
  writeCumulativeImport: vi.fn(async () => ({})),
  ...overrides,
})

const fakeAuth: AnyMiddleware = (req, _res, next) => {
  if (req.headers.authorization === 'Bearer session-alice') {
    req.user = 'alice'
    return next()
  }
  next(Object.assign(new Error('Unauthorized'), { status: 401 }))
}

const setup = (
  centralDb = fakeCentralDb(),
  {
    ingest = fakeIngest(),
    refusal = null,
  }: { ingest?: Omit<HealthBridgeIngestDeps, 'log'>; refusal?: ReadOnlyRefusal | null } = {},
) => {
  const audit = vi.fn()
  const logs: string[] = []
  const app = express()
  mountRateLimits(
    app,
    createRateLimits({
      accountOf: () => undefined,
      clientIp: (req) => req.get('x-client-ip'),
      now: () => 0,
      uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
    }),
  )
  app.use(json({ limit: '10mb' }))
  app.use(
    '/health-bridge',
    createHealthBridgeRouter({
      audit,
      authMiddleware: fakeAuth,
      ingest,
      log: (message) => logs.push(message),
      pairing: {
        apiBaseUrl: 'https://aurboda.example/api',
        centralDb,
        isDeletedUser: () => false,
        now: () => new Date('2026-12-10T16:00:00Z'),
      },
      readOnlyRefusal: async () => refusal,
    }),
  )
  app.use('/health-bridge/v1/pairing/redeem', healthBridgeProtocolBodyErrors)
  app.use('/health-bridge/v1/batches', healthBridgeBatchBodyErrors)
  app.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message, success: false })
  })
  return { audit, centralDb, http: request(app), ingest, logs }
}

describe('GET /health-bridge/health', () => {
  test('answers the probe, unauthenticated', async () => {
    const res = await setup().http.get('/health-bridge/health')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ local_first_default: true, service: 'health-bridge-receiver', status: 'ok' })
  })
})

describe('GET /health-bridge/v1/capabilities', () => {
  test('answers the capabilities to a paired device, not cached', async () => {
    const res = await setup()
      .http.get('/health-bridge/v1/capabilities')
      .set('Authorization', `Bearer ${CREDENTIAL}`)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/^application\/json/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toEqual({
      batch_schema_id: 'health_bridge.batch.v1',
      nutrition_supported: false,
      schema_id: 'health_bridge.receiver_capabilities.v1',
    })
  })

  test.each([
    ['no credential', undefined],
    ['a malformed credential', 'Bearer hb_short'],
    ['an unknown credential', `Bearer hb_${'c'.repeat(43)}`],
    ['a session token', 'Bearer session-alice'],
  ])('refuses %s with 401 and WWW-Authenticate: Bearer', async (_label, header) => {
    const req = setup().http.get('/health-bridge/v1/capabilities')
    const res = await (header ? req.set('Authorization', header) : req)
    expect(res.status).toBe(401)
    expect(res.headers['www-authenticate']).toBe('Bearer')
    expect(res.body).toEqual({ error: 'unauthorized' })
  })
})

describe('POST /health-bridge/v1/pairing/redeem', () => {
  test('answers exactly the completion body', async () => {
    const { http, logs } = setup()
    const res = await http.post('/health-bridge/v1/pairing/redeem').send(redeemBody)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      label: 'Aurboda (aurboda.example)',
      receiver_url: RECEIVER_URL,
      schema_id: 'health_bridge.receiver_pairing_completion.v1',
      schema_version: '1.0.0',
    })
    expect(logs).toEqual(['Health Bridge device paired for alice'])
  })

  test('a refusal is the one invalid body, and the log holds no secret', async () => {
    const centralDb = fakeCentralDb({
      redeemHealthBridgeInvitation: vi.fn(async () => ({
        ok: false as const,
        reason: 'used' as const,
        username: 'alice',
      })),
    })
    const { http, logs } = setup(centralDb)
    const res = await http.post('/health-bridge/v1/pairing/redeem').send(redeemBody)
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'pairing_invitation_invalid' })
    expect(logs).toEqual(['Health Bridge pairing refused (used) for alice'])
    expect(logs.join()).not.toContain(redeemBody.invitation_secret)
    expect(logs.join()).not.toContain(CREDENTIAL)
  })

  test.each([
    ['a manual code', { ...redeemBody, invitation_code: 'ABCDE-FGHIJ-KLM', invitation_secret: undefined }],
    ['an extra key', { ...redeemBody, transport: 'direct' }],
  ])('refuses %s the same way', async (_label, body) => {
    const { centralDb, http } = setup()
    const res = await http.post('/health-bridge/v1/pairing/redeem').send(body)
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'pairing_invitation_invalid' })
    expect(centralDb.redeemHealthBridgeInvitation).not.toHaveBeenCalled()
  })

  test('refuses an oversized body', async () => {
    const { centralDb, http } = setup()
    const res = await http
      .post('/health-bridge/v1/pairing/redeem')
      .send({ ...redeemBody, invitation_secret: `hbi_${'x'.repeat(MAX_REDEEM_BODY_BYTES)}` })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'pairing_invitation_invalid' })
    expect(centralDb.redeemHealthBridgeInvitation).not.toHaveBeenCalled()
  })

  test('refuses a body that is not JSON in the protocol shape', async () => {
    const res = await setup()
      .http.post('/health-bridge/v1/pairing/redeem')
      .set('Content-Type', 'application/json')
      .send('{not json')
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'pairing_invitation_invalid' })
  })

  test('a store failure is a 500 in the protocol shape', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const centralDb = fakeCentralDb({
      redeemHealthBridgeInvitation: vi.fn(async () => {
        throw new Error('down')
      }),
    })
    const res = await setup(centralDb).http.post('/health-bridge/v1/pairing/redeem').send(redeemBody)
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'internal_error' })
    error.mockRestore()
  })

  test('too many attempts from one address answer 429 with Retry-After', async () => {
    const { http } = setup()
    const redeem = () =>
      http.post('/health-bridge/v1/pairing/redeem').set('X-Client-IP', CLIENT).send(redeemBody)
    for (let i = 0; i < RATE_LIMITS.health_bridge_redeems.capacity; i++) {
      expect((await redeem()).status).toBe(200)
    }
    const refused = await redeem()
    expect(refused.status).toBe(429)
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0)
    expect(refused.body).toEqual({ error: 'pairing_rate_limited' })
  })
})

describe('signed-in routes', () => {
  test.each([
    ['post', '/health-bridge/pairings'],
    ['get', '/health-bridge/devices'],
    ['delete', `/health-bridge/devices/${DEVICE_ID}`],
  ] as const)('%s %s refuses without a session', async (method, path) => {
    const { centralDb, http } = setup()
    const res = await http[method](path)
    expect(res.status).toBe(401)
    expect(centralDb.createHealthBridgeInvitationWithinLimit).not.toHaveBeenCalled()
    expect(centralDb.deleteHealthBridgeDevice).not.toHaveBeenCalled()
  })

  test('POST /pairings answers the invitation and audits it without the secret', async () => {
    const { audit, http } = setup()
    const res = await http
      .post('/health-bridge/pairings')
      .set('Authorization', 'Bearer session-alice')
      .send({ device_name: 'Work phone', server_url: 'http://192.168.1.10:8080/api/' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      expires_at: '2026-12-10T16:20:00.000Z',
      invitation: {
        expires_at: '2026-12-10T16:20:00Z',
        label: 'Aurboda (192.168.1.10)',
        receiver_url: 'http://192.168.1.10:8080/api/health-bridge/v1/batches',
        redeem_url: 'http://192.168.1.10:8080/api/health-bridge/v1/pairing/redeem',
        schema_id: 'health_bridge.receiver_pairing_invitation.v2',
        schema_version: '2.0.0',
      },
      success: true,
    })
    expect(Object.keys(res.body.invitation).sort()).toEqual([
      'expires_at',
      'invitation_secret',
      'label',
      'receiver_url',
      'redeem_url',
      'schema_id',
      'schema_version',
    ])
    expect(res.body.link).toMatch(/^healthbridge:\/\/pair\?payload=[A-Za-z0-9_-]+$/)
    expect(audit).toHaveBeenCalledWith('alice', 'Health Bridge pairing created', {
      device_name: 'Work phone',
      label: 'Aurboda (192.168.1.10)',
    })
    expect(JSON.stringify(audit.mock.calls)).not.toContain(res.body.invitation.invitation_secret)
  })

  test('POST /pairings refuses an invalid server URL in Aurboda’s error shape', async () => {
    const res = await setup()
      .http.post('/health-bridge/pairings')
      .set('Authorization', 'Bearer session-alice')
      .send({ server_url: 'https://user:pw@example.com' })
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ success: false })
    expect(res.body.error).toContain('server_url')
  })

  test('POST /pairings refuses at the open invitation cap', async () => {
    const centralDb = fakeCentralDb({ createHealthBridgeInvitationWithinLimit: vi.fn(async () => undefined) })
    const res = await setup(centralDb)
      .http.post('/health-bridge/pairings')
      .set('Authorization', 'Bearer session-alice')
      .send({})
    expect(res.status).toBe(400)
    expect(res.body).toEqual({
      error: 'Too many open pairing invitations. Wait for one to expire.',
      success: false,
    })
  })

  test('GET /devices lists the devices', async () => {
    const res = await setup().http.get('/health-bridge/devices').set('Authorization', 'Bearer session-alice')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      devices: [
        {
          id: DEVICE_ID,
          last_used_at: null,
          name: 'iPhone',
          paired_at: '2026-12-10T16:00:00.000Z',
          platform: 'ios',
        },
      ],
      success: true,
    })
  })

  test('DELETE /devices/:id revokes and audits, and 404s an unknown or non-UUID id', async () => {
    const { audit, http } = setup()
    const revoke = (id: string) =>
      http.delete(`/health-bridge/devices/${id}`).set('Authorization', 'Bearer session-alice')

    const ok = await revoke(DEVICE_ID)
    expect(ok.status).toBe(200)
    expect(ok.body).toEqual({ success: true })
    expect(audit).toHaveBeenCalledWith('alice', 'Health Bridge device revoked', {
      id: DEVICE_ID,
      name: 'iPhone',
    })

    expect((await revoke('6f1c2a4b-9d3e-4f5a-8b7c-1d2e3f4a5b6c')).status).toBe(404)
    expect((await revoke('not-a-uuid')).status).toBe(404)
  })
})

describe('POST /health-bridge/v1/batches', () => {
  const upload = (http: ReturnType<typeof setup>['http'], body: unknown, credential = CREDENTIAL) =>
    http
      .post('/health-bridge/v1/batches')
      .set('Authorization', `Bearer ${credential}`)
      .send(body as object)

  test('stores a batch and answers 202 with its counts', async () => {
    const { http, ingest } = setup()
    const res = await upload(http, batch({ sleep_sessions: [sleepSession()] }))
    expect(res.status).toBe(202)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toEqual({
      deleted_record_count: 0,
      health_type_count: 9,
      sample_count: 0,
      sleep_session_count: 1,
      source: 'receiver',
      source_count: 1,
      status: 'succeeded',
      sync_cursor_count: 1,
      workout_count: 0,
    })
    expect(ingest.insertActivities).toHaveBeenCalledWith('alice', [
      expect.objectContaining({ external_id: 'hk-sleep-1' }),
    ])
  })

  test.each([
    ['no credential', undefined],
    ['an unknown credential', `hb_${'c'.repeat(43)}`],
  ])('refuses %s with 401 and WWW-Authenticate: Bearer', async (_label, credential) => {
    const { http, ingest } = setup()
    const req = http.post('/health-bridge/v1/batches')
    const res = await (credential ? req.set('Authorization', `Bearer ${credential}`) : req).send(batch())
    expect(res.status).toBe(401)
    expect(res.headers['www-authenticate']).toBe('Bearer')
    expect(res.body).toEqual({ error: 'unauthorized' })
    expect(ingest.insertRawRecords).not.toHaveBeenCalled()
  })

  test('a read-only account is refused with 402 and nothing is stored', async () => {
    const refusal = { error: 'Your plan has expired', payment_url: null }
    const { http, ingest } = setup(fakeCentralDb(), { refusal })
    const res = await upload(http, batch())
    expect(res.status).toBe(402)
    expect(res.body).toEqual({ ...refusal, success: false })
    expect(ingest.insertRawRecords).not.toHaveBeenCalled()
  })

  test('a source naming another installation is refused with 403', async () => {
    const other = 'apple_health.phone.00000000-0000-4000-8000-000000000001'
    const { http, ingest } = setup()
    const res = await upload(
      http,
      batch({
        sleep_sessions: [sleepSession({ source_key: other })],
        sources: [{ kind: 'phone', name: 'Phone', source_key: other }],
      }),
    )
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 'source_principal_mismatch' })
    expect(ingest.insertRawRecords).not.toHaveBeenCalled()
  })

  test('an older sleep baseline reset is refused with 409 and the stored epoch', async () => {
    const b = batch({ sleep_sessions: [sleepSession()] })
    b.sync.cursors.push(
      {
        cursor_kind: 'anchored_sleep_baseline_reset',
        cursor_value: 'v2:4',
        source_key: 'apple_health.phone',
      },
      { cursor_kind: 'anchored_sleep_sync', cursor_value: '{}', source_key: 'apple_health.phone' },
    )
    const res = await upload(setup().http, b)
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: 'sleep_baseline_reset_epoch_conflict', minimum_reset_epoch: 5 })
  })

  test('a body over 5,000,000 bytes is refused with 413', async () => {
    const { http, ingest } = setup()
    const res = await upload(http, { ...batch(), padding: 'x'.repeat(5_000_001) })
    expect(res.status).toBe(413)
    expect(res.body).toEqual({ error: 'payload too large' })
    expect(ingest.insertRawRecords).not.toHaveBeenCalled()
  })

  test.each([
    ['a batch without its samples', { ...batch(), samples: undefined }],
    ['another schema', { ...batch(), schema_id: 'health_bridge.batch.v2' }],
  ])('%s is refused with 422', async (_label, body) => {
    const { http, ingest } = setup()
    const res = await upload(http, body)
    expect(res.status).toBe(422)
    expect(res.body).toEqual({ error: 'payload does not match health_bridge.batch.v1 schema' })
    expect(ingest.insertRawRecords).not.toHaveBeenCalled()
  })

  test('a reset cursor that does not parse is refused with 422', async () => {
    const b = batch()
    b.sync.cursors.push({
      cursor_kind: 'anchored_sleep_baseline_reset',
      cursor_value: 'v2:soon',
      source_key: 'apple_health.phone',
    })
    const res = await upload(setup().http, b)
    expect(res.status).toBe(422)
  })

  test('a body that is not JSON is refused with 422 in the protocol shape', async () => {
    const res = await setup()
      .http.post('/health-bridge/v1/batches')
      .set('Authorization', `Bearer ${CREDENTIAL}`)
      .set('Content-Type', 'application/json')
      .send('{not json')
    expect(res.status).toBe(422)
    expect(res.body).toEqual({ error: 'payload does not match health_bridge.batch.v1 schema' })
  })

  test('a storage failure is a 500, logged without the batch', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ingest = fakeIngest({
      insertRawRecords: vi.fn(async () => {
        throw Object.assign(new Error('invalid input syntax: "hk-sleep-1"'), { code: '22P02' })
      }),
    })
    const res = await upload(
      setup(fakeCentralDb(), { ingest }).http,
      batch({ sleep_sessions: [sleepSession()] }),
    )
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'records could not be stored' })
    expect(error).toHaveBeenCalledWith('Health Bridge batch could not be stored:', '22P02')
    expect(JSON.stringify(error.mock.calls)).not.toContain('hk-sleep-1')
    error.mockRestore()
  })
})
