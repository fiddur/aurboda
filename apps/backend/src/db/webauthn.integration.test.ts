import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  deleteWebAuthnCredential,
  getWebAuthnCredentialById,
  getWebAuthnCredentialsForUser,
  insertWebAuthnCredential,
  updateWebAuthnCredentialNickname,
  updateWebAuthnCredentialUsage,
} from './webauthn.ts'

const CONTAINER_TIMEOUT = 120_000

const insert = (user: string, credentialId: string, counter: number) =>
  insertWebAuthnCredential(user, {
    backedUp: true,
    counter,
    credentialId,
    deviceType: 'multiDevice',
    nickname: 'Laptop',
    publicKey: Buffer.from([1, 2, 3]),
    transports: ['internal', 'hybrid'],
  })

describe('WebAuthn credentials integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('insertWebAuthnCredential stores a credential that reads back by id and in the list', async () => {
    const user = getTestUser()
    await insert(user, 'cred-1', 0)

    const row = await getWebAuthnCredentialById(user, 'cred-1')
    expect(row).toMatchObject({
      backed_up: true,
      credential_id: 'cred-1',
      device_type: 'multiDevice',
      last_used_at: null,
      nickname: 'Laptop',
      transports: ['internal', 'hybrid'],
    })
    expect(Number(row?.counter)).toBe(0)
    expect([...(row?.public_key ?? [])]).toEqual([1, 2, 3])
    expect((await getWebAuthnCredentialsForUser(user)).map((r) => r.credential_id)).toEqual(['cred-1'])
    expect(await getWebAuthnCredentialById(user, 'missing')).toBeNull()
  })

  test('updateWebAuthnCredentialUsage accepts zero counters, which many passkeys always report', async () => {
    const user = getTestUser()
    await insert(user, 'cred-1', 0)

    expect(await updateWebAuthnCredentialUsage(user, 'cred-1', 0, 0)).toBe(true)
    const row = await getWebAuthnCredentialById(user, 'cred-1')
    expect(Number(row?.counter)).toBe(0)
    expect(row?.last_used_at).toBeInstanceOf(Date)
  })

  test('updateWebAuthnCredentialUsage moves a counter forward and refuses one that does not advance', async () => {
    const user = getTestUser()
    await insert(user, 'cred-1', 5)

    expect(await updateWebAuthnCredentialUsage(user, 'cred-1', 5, 6)).toBe(true)
    expect(Number((await getWebAuthnCredentialById(user, 'cred-1'))?.counter)).toBe(6)

    expect(await updateWebAuthnCredentialUsage(user, 'cred-1', 6, 6)).toBe(false)
    expect(await updateWebAuthnCredentialUsage(user, 'cred-1', 6, 0)).toBe(false)
    expect(Number((await getWebAuthnCredentialById(user, 'cred-1'))?.counter)).toBe(6)
  })

  test('updateWebAuthnCredentialUsage takes bigint counters', async () => {
    const user = getTestUser()
    await insert(user, 'cred-1', 1)

    expect(await updateWebAuthnCredentialUsage(user, 'cred-1', 1n, 2n ** 33n)).toBe(true)
    expect(Number((await getWebAuthnCredentialById(user, 'cred-1'))?.counter)).toBe(2 ** 33)
  })

  test('updateWebAuthnCredentialNickname and deleteWebAuthnCredential change only the named credential', async () => {
    const user = getTestUser()
    await insert(user, 'cred-1', 0)
    await insert(user, 'cred-2', 0)

    expect(await updateWebAuthnCredentialNickname(user, 'cred-1', 'Phone')).toBe(true)
    expect((await getWebAuthnCredentialById(user, 'cred-1'))?.nickname).toBe('Phone')
    expect(await updateWebAuthnCredentialNickname(user, 'missing', 'X')).toBe(false)

    expect(await deleteWebAuthnCredential(user, 'cred-2')).toBe(true)
    expect(await deleteWebAuthnCredential(user, 'cred-2')).toBe(false)
    expect((await getWebAuthnCredentialsForUser(user)).map((r) => r.credential_id)).toEqual(['cred-1'])
  })
})
