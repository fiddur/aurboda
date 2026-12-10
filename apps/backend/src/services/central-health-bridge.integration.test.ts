import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'

import type { HealthBridgeRedeem } from './central-health-bridge.ts'

import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { type CentralDb, createCentralDb } from './central-db.ts'
import {
  hashDeviceCredential,
  hashInstallationId,
  hashInvitationSecret,
  MAX_HEALTH_BRIDGE_DEVICES,
  MAX_OPEN_HEALTH_BRIDGE_INVITATIONS,
  redeemPairing,
  resolveHealthBridgeDevice,
} from './health-bridge-pairing.ts'

const CONTAINER_TIMEOUT = 120_000

const adminUri = () => {
  const uri = inject('pgAdminUri')
  if (!uri) {
    throw new Error('Test database not available: this run started without the integration global setup')
  }
  return new URL(uri)
}

const databaseUri = (database: string) => {
  const uri = adminUri()
  uri.pathname = `/${database}`
  return uri.toString()
}

const centralDatabase = `central_health_bridge_${randomBytes(4).toString('hex')}`
let admin: Client
let centralPool: UserDb
let centralDb: CentralDb

beforeAll(async () => {
  admin = new Client({ connectionString: adminUri().toString() })
  await admin.connect()
  await admin.query(format('CREATE DATABASE %I', centralDatabase))
  centralPool = createRolePool({ connectionString: databaseUri(centralDatabase), max: 3 })
  centralDb = createCentralDb({
    getClient: async () => centralPool,
    withTransaction: (fn) => withTransaction(centralPool, fn),
  })
  // Twice, as every start runs it: the tables and index are created once and kept.
  await centralDb.initializeCentralDb()
  await centralDb.initializeCentralDb()
}, CONTAINER_TIMEOUT)

afterAll(async () => {
  await centralPool?.end()
  await admin?.query(format('DROP DATABASE IF EXISTS %I WITH (FORCE)', centralDatabase)).catch(() => {})
  await admin?.end()
})

beforeEach(async () => {
  await centralPool.query('TRUNCATE TABLE health_bridge_invitations, health_bridge_devices')
})

const RECEIVER_URL = 'https://aurboda.example/api/health-bridge/v1/batches'
const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000)
const installation = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const credential = (n: number) => `hb_${String(n).padStart(43, 'x')}`

const invite = async (username: string, secret: string, expiresAt = minutesFromNow(20), limit = 10) =>
  centralDb.createHealthBridgeInvitationWithinLimit(
    {
      device_name: 'iPhone',
      expires_at: expiresAt,
      label: 'Aurboda (aurboda.example)',
      receiver_url: RECEIVER_URL,
      secret_hash: hashInvitationSecret(secret),
      username,
    },
    limit,
  )

const redeem = (secret: string, device: number, cred = device, overrides: Partial<HealthBridgeRedeem> = {}) =>
  centralDb.redeemHealthBridgeInvitation({
    credential_hash: hashDeviceCredential(credential(cred)),
    device_limit: MAX_HEALTH_BRIDGE_DEVICES,
    installation_hash: hashInstallationId(installation(device)),
    isDeletedUser: () => false,
    now: new Date(),
    platform: 'ios',
    secret_hash: hashInvitationSecret(secret),
    ...overrides,
  })

const resolve = (cred: number) =>
  resolveHealthBridgeDevice(
    { centralDb, isDeletedUser: () => false, now: () => new Date() },
    `Bearer ${credential(cred)}`,
  )

const countInvitations = async (username: string) =>
  (
    await centralPool.query<{ count: number }>(
      'SELECT COUNT(*)::integer AS count FROM health_bridge_invitations WHERE username = $1',
      [username],
    )
  ).rows[0]!.count

describe('Health Bridge invitations', () => {
  test('at most the limit of open invitations per user', async () => {
    for (let i = 0; i < MAX_OPEN_HEALTH_BRIDGE_INVITATIONS; i++) {
      expect(await invite('alice', `s${i}`, undefined, MAX_OPEN_HEALTH_BRIDGE_INVITATIONS)).toBeDefined()
    }
    expect(await invite('alice', 'one-more', undefined, MAX_OPEN_HEALTH_BRIDGE_INVITATIONS)).toBeUndefined()
    expect(await invite('bob', 'b', undefined, MAX_OPEN_HEALTH_BRIDGE_INVITATIONS)).toBeDefined()
  })

  test('creating one drops expired unredeemed invitations and redeemed ones older than a day', async () => {
    for (const secret of ['expired', 'old-redeemed', 'new-redeemed', 'open']) await invite('alice', secret)
    await invite('bob', 'bob-expired')
    const set = (assignments: string, secret: string) =>
      centralPool.query(`UPDATE health_bridge_invitations SET ${assignments} WHERE secret_hash = $1`, [
        hashInvitationSecret(secret),
      ])
    await set("expires_at = NOW() - INTERVAL '1 minute'", 'expired')
    await set("expires_at = NOW() - INTERVAL '1 minute'", 'bob-expired')
    await set("redeemed_at = NOW() - INTERVAL '2 days'", 'old-redeemed')
    await set("redeemed_at = NOW(), expires_at = NOW() - INTERVAL '1 minute'", 'new-redeemed')
    expect(await countInvitations('alice')).toBe(4)

    await invite('alice', 'another')
    const left = await centralPool.query<{ secret_hash: string }>(
      'SELECT secret_hash FROM health_bridge_invitations WHERE username = $1',
      ['alice'],
    )
    expect(left.rows.map((row) => row.secret_hash).sort()).toEqual(
      ['new-redeemed', 'open', 'another'].map(hashInvitationSecret).sort(),
    )
    expect(await countInvitations('bob')).toBe(1)
  })

  test('an expired invitation does not count towards the limit', async () => {
    await invite('alice', 'expired', minutesFromNow(-1), 1)
    expect(await invite('alice', 'fresh', undefined, 1)).toBeDefined()
  })
})

describe('Health Bridge redeem', () => {
  test('pairs the device, and its credential resolves', async () => {
    await invite('alice', 'secret')
    expect(await redeem('secret', 1)).toEqual({
      label: 'Aurboda (aurboda.example)',
      ok: true,
      receiver_url: RECEIVER_URL,
      username: 'alice',
    })
    const devices = await centralDb.listHealthBridgeDevices('alice')
    expect(devices).toHaveLength(1)
    expect(devices[0]).toMatchObject({ last_used_at: null, name: 'iPhone', platform: 'ios' })
    expect(await resolve(1)).toMatchObject({
      installation_hash: hashInstallationId(installation(1)),
      username: 'alice',
    })
  })

  test('stores only hashes', async () => {
    await invite('alice', 'secret')
    await redeem('secret', 1)
    const rows = JSON.stringify([
      (await centralPool.query('SELECT * FROM health_bridge_invitations')).rows,
      (await centralPool.query('SELECT * FROM health_bridge_devices')).rows,
    ])
    expect(rows).not.toContain('secret"')
    expect(rows).not.toContain(credential(1))
    expect(rows).not.toContain(installation(1))
  })

  test('an unknown secret is refused', async () => {
    expect(await redeem('nope', 1)).toEqual({ ok: false, reason: 'unknown' })
  })

  test('single use: a second device is refused', async () => {
    await invite('alice', 'secret')
    expect((await redeem('secret', 1)).ok).toBe(true)
    expect(await redeem('secret', 2)).toEqual({ ok: false, reason: 'used', username: 'alice' })
    expect(await centralDb.listHealthBridgeDevices('alice')).toHaveLength(1)
  })

  test('the same device retrying with the same credential is answered again, even after expiry', async () => {
    await invite('alice', 'secret')
    expect((await redeem('secret', 1)).ok).toBe(true)
    expect(await redeem('secret', 1, 1, { now: minutesFromNow(60) })).toMatchObject({
      ok: true,
      username: 'alice',
    })
    expect(await redeem('secret', 1, 9)).toEqual({ ok: false, reason: 'used', username: 'alice' })
  })

  test('a retry after the device was revoked is refused', async () => {
    await invite('alice', 'secret')
    await redeem('secret', 1)
    const [device] = await centralDb.listHealthBridgeDevices('alice')
    expect(await centralDb.deleteHealthBridgeDevice('alice', device!.id)).toEqual({
      id: device!.id,
      name: 'iPhone',
    })
    expect(await redeem('secret', 1)).toEqual({ ok: false, reason: 'used', username: 'alice' })
    expect(await resolve(1)).toBeNull()
  })

  test('an expired invitation is refused', async () => {
    await invite('alice', 'secret', minutesFromNow(-1))
    expect(await redeem('secret', 1)).toEqual({ ok: false, reason: 'expired', username: 'alice' })
  })

  test('a deleted account is refused', async () => {
    await invite('alice', 'secret')
    expect(await redeem('secret', 1, 1, { isDeletedUser: (user) => user === 'alice' })).toEqual({
      ok: false,
      reason: 'deleted_user',
      username: 'alice',
    })
    expect(await centralDb.listHealthBridgeDevices('alice')).toHaveLength(0)
  })

  test('pairing the same installation again replaces its credential', async () => {
    await invite('alice', 'first')
    await redeem('first', 1, 1)
    const [before] = await centralDb.listHealthBridgeDevices('alice')
    await centralDb.touchHealthBridgeDevice(before!.id)

    await invite('alice', 'second')
    expect((await redeem('second', 1, 2)).ok).toBe(true)
    const after = await centralDb.listHealthBridgeDevices('alice')
    expect(after).toHaveLength(1)
    expect(after[0]!.id).toBe(before!.id)
    expect(after[0]!.last_used_at).toBeNull()
    expect(await resolve(1)).toBeNull()
    expect(await resolve(2)).toMatchObject({ username: 'alice' })
  })

  test('a credential another device holds is refused', async () => {
    await invite('alice', 'a')
    await redeem('a', 1, 1)
    await invite('bob', 'b')
    expect(await redeem('b', 2, 1)).toEqual({ ok: false, reason: 'credential_taken', username: 'bob' })
    expect(await centralDb.listHealthBridgeDevices('bob')).toHaveLength(0)
    expect(
      (
        await centralPool.query('SELECT redeemed_at FROM health_bridge_invitations WHERE username = $1', [
          'bob',
        ])
      ).rows[0],
    ).toEqual({ redeemed_at: null })
  })

  test('a new installation past the device limit is refused, but a paired one may pair again', async () => {
    await invite('alice', 'a')
    await invite('alice', 'b')
    await invite('alice', 'c')
    expect((await redeem('a', 1, 1, { device_limit: 1 })).ok).toBe(true)
    expect(await redeem('b', 2, 2, { device_limit: 1 })).toEqual({
      ok: false,
      reason: 'too_many_devices',
      username: 'alice',
    })
    expect((await redeem('c', 1, 3, { device_limit: 1 })).ok).toBe(true)
  })

  test('the service refuses a manual code and a malformed body without the store', async () => {
    const deps = { centralDb, isDeletedUser: () => false, now: () => new Date() }
    await invite('alice', 'secret')
    expect(
      await redeemPairing(deps, {
        device_credential: credential(1),
        installation_id: installation(1),
        invitation_code: 'ABCDE-FGHIJ-KLM',
        platform: 'ios',
      }),
    ).toEqual({ ok: false, reason: 'manual_code' })
    expect(
      await redeemPairing(deps, {
        device_credential: credential(1),
        installation_id: installation(1).toUpperCase(),
        invitation_secret: 'secret',
        platform: 'ios',
      }),
    ).toMatchObject({ ok: true })
    expect(await resolve(1)).toMatchObject({ installation_hash: hashInstallationId(installation(1)) })
  })
})

describe('Health Bridge devices', () => {
  test('list and delete are scoped to the user', async () => {
    await invite('alice', 'a')
    await redeem('a', 1)
    await invite('bob', 'b')
    await redeem('b', 2)
    const [aliceDevice] = await centralDb.listHealthBridgeDevices('alice')
    expect(await centralDb.listHealthBridgeDevices('bob')).toHaveLength(1)
    expect(await centralDb.deleteHealthBridgeDevice('bob', aliceDevice!.id)).toBeNull()
    expect(await centralDb.listHealthBridgeDevices('alice')).toHaveLength(1)
    expect(await centralDb.deleteHealthBridgeDevice('alice', aliceDevice!.id)).not.toBeNull()
    expect(await centralDb.listHealthBridgeDevices('alice')).toHaveLength(0)
  })

  test('lists newest first', async () => {
    await invite('alice', 'a')
    await redeem('a', 1)
    await centralPool.query("UPDATE health_bridge_devices SET paired_at = NOW() - INTERVAL '1 hour'")
    await invite('alice', 'b')
    await redeem('b', 2)
    const devices = await centralDb.listHealthBridgeDevices('alice')
    const second = await resolve(2)
    expect(devices.map((d) => d.id)[0]).toBe(second!.id)
  })

  test('touch records the use', async () => {
    await invite('alice', 'a')
    await redeem('a', 1)
    const found = await centralDb.findHealthBridgeDeviceByCredentialHash(hashDeviceCredential(credential(1)))
    expect(found?.last_used_at).toBeNull()
    await centralDb.touchHealthBridgeDevice(found!.id)
    expect(
      (await centralDb.findHealthBridgeDeviceByCredentialHash(hashDeviceCredential(credential(1))))
        ?.last_used_at,
    ).toBeInstanceOf(Date)
  })

  test('keeps the sleep reset epoch with the device, never lowering it', async () => {
    await invite('alice', 'a')
    await redeem('a', 1)
    const hash = hashDeviceCredential(credential(1))
    const found = await centralDb.findHealthBridgeDeviceByCredentialHash(hash)
    expect(found?.sleep_reset_epoch).toBeNull()
    await centralDb.setHealthBridgeSleepResetEpoch(found!.id, 7)
    expect((await centralDb.findHealthBridgeDeviceByCredentialHash(hash))?.sleep_reset_epoch).toBe(7)
    await centralDb.setHealthBridgeSleepResetEpoch(found!.id, 3)
    expect((await centralDb.findHealthBridgeDeviceByCredentialHash(hash))?.sleep_reset_epoch).toBe(7)
    await centralDb.setHealthBridgeSleepResetEpoch(found!.id, 1765382400000)
    expect((await centralDb.findHealthBridgeDeviceByCredentialHash(hash))?.sleep_reset_epoch).toBe(
      1765382400000,
    )
  })

  test("deleting the account's central data removes its invitations and devices and no one else's", async () => {
    await invite('alice', 'a')
    await redeem('a', 1)
    await invite('alice', 'open')
    await invite('bob', 'b')
    await redeem('b', 2)
    const counts = await centralDb.deleteAllCentralUserData('alice')
    expect(counts.health_bridge_devices).toBe(1)
    expect(counts.health_bridge_invitations).toBe(2)
    expect(await centralDb.listHealthBridgeDevices('alice')).toHaveLength(0)
    expect(await countInvitations('alice')).toBe(0)
    expect(await centralDb.listHealthBridgeDevices('bob')).toHaveLength(1)
    expect(await countInvitations('bob')).toBe(1)
  })
})
