import { describe, expect, test, vi } from 'vitest'

import type { HealthBridgeCentralApi, HealthBridgeDeviceOwner } from './central-health-bridge.ts'

import {
  buildInvitation,
  createPairing,
  formatProtocolTime,
  hashDeviceCredential,
  hashInstallationId,
  hashInvitationSecret,
  HEALTH_BRIDGE_INVITATION_TTL_MS,
  isHealthBridgeCredential,
  listDevices,
  MAX_HEALTH_BRIDGE_DEVICES,
  MAX_OPEN_HEALTH_BRIDGE_INVITATIONS,
  MAX_SERVER_HOSTNAME_LENGTH,
  MAX_SERVER_URL_LENGTH,
  normaliseServerUrl,
  pairingLabel,
  pairingLink,
  receiverUrl,
  redeemPairing,
  resolveHealthBridgeDevice,
  revokeDevice,
} from './health-bridge-pairing.ts'

const NOW = new Date('2026-12-10T16:00:00.789Z')
const SECRET = 'hbi_synthetic-secret-for-tests-only'
const CREDENTIAL = `hb_${'a'.repeat(43)}`
const INSTALLATION = '6F1C2A4B-9D3E-4F5A-8B7C-1D2E3F4A5B6C'
const DEVICE_ID = '0b6c1f0e-3f7e-4a43-9a51-3c1d7d1f2a10'

const fakeCentralDb = (overrides: Partial<HealthBridgeCentralApi> = {}) => {
  const db = {
    createHealthBridgeInvitationWithinLimit: vi.fn(async () => ({
      expires_at: new Date(),
      id: 'inv',
      username: 'alice',
    })),
    deleteHealthBridgeDevice: vi.fn(async () => ({ id: DEVICE_ID, name: 'iPhone' })),
    findHealthBridgeDeviceByCredentialHash: vi.fn(async (): Promise<HealthBridgeDeviceOwner | null> => null),
    listHealthBridgeDevices: vi.fn(async () => []),
    redeemHealthBridgeInvitation: vi.fn(async () => ({
      label: 'Aurboda (aurboda.net)',
      ok: true as const,
      receiver_url: 'https://aurboda.net/api/health-bridge/v1/batches',
      username: 'alice',
    })),
    setHealthBridgeSleepResetEpoch: vi.fn(async () => {}),
    touchHealthBridgeDevice: vi.fn(async () => {}),
    ...overrides,
  }
  return db
}

const depsWith = (centralDb = fakeCentralDb()) => ({
  apiBaseUrl: 'https://aurboda.net/api',
  centralDb,
  isDeletedUser: (user: string) => user === 'gone',
  now: () => NOW,
})

const validBody = {
  device_credential: CREDENTIAL,
  installation_id: INSTALLATION,
  invitation_secret: SECRET,
  platform: 'ios',
}

describe('normaliseServerUrl', () => {
  test.each([
    ['https://aurboda.net/api', 'https://aurboda.net/api'],
    ['https://aurboda.net/api/', 'https://aurboda.net/api'],
    ['http://192.168.1.10:8080/api//', 'http://192.168.1.10:8080/api'],
    ['  https://Example.COM  ', 'https://example.com'],
    ['http://aurboda.local:3000', 'http://aurboda.local:3000'],
  ])('accepts %s', (input, url) => expect(normaliseServerUrl(input)).toEqual({ ok: true, url }))

  test.each([
    '',
    'not a url',
    'ftp://aurboda.net/api',
    'https://user:pass@aurboda.net/api',
    'https://user@aurboda.net/api',
    'https://aurboda.net/api?x=1',
    'https://aurboda.net/api?',
    'https://aurboda.net/api#frag',
    `https://aurboda.net/${'a'.repeat(500)}`,
  ])('refuses %s', (input) => expect(normaliseServerUrl(input)).toEqual({ ok: false }))

  const label = (n: number) => `${'a'.repeat(Math.min(n, 63))}`
  const hostOf = (length: number) => {
    const labels: string[] = []
    let left = length
    while (left > 0) {
      const next = label(left)
      labels.push(next)
      left -= next.length + 1
    }
    return labels.join('.').slice(0, length)
  }

  test('refuses a hostname longer than 253 characters, and the longest accepted fits the label column', () => {
    const longest = hostOf(MAX_SERVER_HOSTNAME_LENGTH)
    expect(longest).toHaveLength(MAX_SERVER_HOSTNAME_LENGTH)
    const accepted = normaliseServerUrl(`https://${longest}`)
    expect(accepted.ok).toBe(true)
    expect(pairingLabel(accepted.ok ? accepted.url : '').length).toBeLessThanOrEqual(300)
    expect(normaliseServerUrl(`https://${hostOf(MAX_SERVER_HOSTNAME_LENGTH + 2)}`)).toEqual({ ok: false })
  })

  test('refuses a path that grows past the cap when encoded, and the longest accepted fits receiver_url', () => {
    const spaces = `https://aurboda.net/${' '.repeat(200)}x`
    expect(spaces.length).toBeLessThanOrEqual(MAX_SERVER_URL_LENGTH)
    expect(normaliseServerUrl(spaces)).toEqual({ ok: false })

    const longest = `https://aurboda.net/${'a'.repeat(MAX_SERVER_URL_LENGTH - 'https://aurboda.net/'.length)}`
    const accepted = normaliseServerUrl(longest)
    expect(accepted).toEqual({ ok: true, url: longest })
    const base = accepted.ok ? accepted.url : ''
    expect(receiverUrl(base).length).toBeLessThanOrEqual(600)
    expect(`${base}/health-bridge/v1/pairing/redeem`.length).toBeLessThanOrEqual(600)
  })
})

describe('formatProtocolTime', () => {
  test('is UTC with seconds and a Z, without milliseconds', () => {
    expect(formatProtocolTime(NOW)).toBe('2026-12-10T16:00:00Z')
  })
})

describe('isHealthBridgeCredential', () => {
  test.each([
    [`hb_${'a'.repeat(43)}`, true],
    [`hb_${'A-z_9'.repeat(50)}`, true],
    [`hb_${'a'.repeat(253)}`, true],
    [`hb_${'a'.repeat(254)}`, false],
    [`hb_${'a'.repeat(42)}`, false],
    [`xx_${'a'.repeat(43)}`, false],
    [`hb_${'a'.repeat(42)}=`, false],
  ])('%s → %s', (token, expected) => expect(isHealthBridgeCredential(token)).toBe(expected))
})

describe('hashes', () => {
  test('the installation id hashes the same in any case', () => {
    expect(hashInstallationId(INSTALLATION)).toBe(hashInstallationId(INSTALLATION.toLowerCase()))
    expect(hashInstallationId(INSTALLATION)).toMatch(/^[0-9a-f]{64}$/)
  })

  test('are SHA-256 hex and differ by purpose', () => {
    expect(hashInvitationSecret(SECRET)).toMatch(/^[0-9a-f]{64}$/)
    expect(hashDeviceCredential(CREDENTIAL)).toMatch(/^[0-9a-f]{64}$/)
    expect(hashInstallationId(INSTALLATION)).not.toBe(hashDeviceCredential(INSTALLATION))
  })
})

describe('buildInvitation and pairingLink', () => {
  const invitation = buildInvitation({
    expires_at: new Date('2026-12-10T16:20:00Z'),
    secret: SECRET,
    server_url: 'http://192.168.1.10:8080/api',
  })

  test('has exactly the seven keys of the protocol', () => {
    expect(invitation).toEqual({
      expires_at: '2026-12-10T16:20:00Z',
      invitation_secret: SECRET,
      label: 'Aurboda (192.168.1.10)',
      receiver_url: 'http://192.168.1.10:8080/api/health-bridge/v1/batches',
      redeem_url: 'http://192.168.1.10:8080/api/health-bridge/v1/pairing/redeem',
      schema_id: 'health_bridge.receiver_pairing_invitation.v2',
      schema_version: '2.0.0',
    })
  })

  test('the link carries the invitation as unpadded base64url, and decodes back to it', () => {
    const link = pairingLink(invitation)
    expect(link.startsWith('healthbridge://pair?payload=')).toBe(true)
    const payload = link.slice('healthbridge://pair?payload='.length)
    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))).toEqual(invitation)
  })
})

describe('createPairing', () => {
  test('stores only hashes, and answers the invitation and its link', async () => {
    const centralDb = fakeCentralDb()
    const result = await createPairing(
      depsWith(centralDb),
      'alice',
      { device_name: ' Work phone ' },
      () => SECRET,
    )
    const expires = new Date(Math.floor((NOW.getTime() + HEALTH_BRIDGE_INVITATION_TTL_MS) / 1000) * 1000)

    expect(centralDb.createHealthBridgeInvitationWithinLimit).toHaveBeenCalledWith(
      {
        device_name: 'Work phone',
        expires_at: expires,
        label: 'Aurboda (aurboda.net)',
        receiver_url: 'https://aurboda.net/api/health-bridge/v1/batches',
        secret_hash: hashInvitationSecret(SECRET),
        username: 'alice',
      },
      MAX_OPEN_HEALTH_BRIDGE_INVITATIONS,
    )
    expect(
      JSON.stringify(vi.mocked(centralDb.createHealthBridgeInvitationWithinLimit).mock.calls),
    ).not.toContain(SECRET)
    expect(result).toMatchObject({ expires_at: '2026-12-10T16:20:00.000Z', ok: true })
    if (!result.ok) throw new Error('not created')
    expect(result.invitation.invitation_secret).toBe(SECRET)
    expect(result.invitation.expires_at).toBe('2026-12-10T16:20:00Z')
    expect(result.link).toBe(pairingLink(result.invitation))
  })

  test('defaults the device name and takes the given server URL', async () => {
    const centralDb = fakeCentralDb()
    const result = await createPairing(depsWith(centralDb), 'alice', {
      server_url: 'http://192.168.1.10:8080/api/',
    })
    expect(vi.mocked(centralDb.createHealthBridgeInvitationWithinLimit).mock.calls[0]?.[0]).toMatchObject({
      device_name: 'iPhone',
      label: 'Aurboda (192.168.1.10)',
      receiver_url: 'http://192.168.1.10:8080/api/health-bridge/v1/batches',
    })
    expect(result.ok && result.invitation.redeem_url).toBe(
      'http://192.168.1.10:8080/api/health-bridge/v1/pairing/redeem',
    )
  })

  test('refuses an invalid server URL without storing anything', async () => {
    const centralDb = fakeCentralDb()
    expect(await createPairing(depsWith(centralDb), 'alice', { server_url: 'ftp://x' })).toEqual({
      ok: false,
      reason: 'invalid_server_url',
    })
    expect(centralDb.createHealthBridgeInvitationWithinLimit).not.toHaveBeenCalled()
  })

  test('answers too_many at the cap', async () => {
    const centralDb = fakeCentralDb({ createHealthBridgeInvitationWithinLimit: vi.fn(async () => undefined) })
    expect(await createPairing(depsWith(centralDb), 'alice', {})).toEqual({ ok: false, reason: 'too_many' })
  })

  test('generates a fresh hbi_ secret each time', async () => {
    const a = await createPairing(depsWith(), 'alice', {})
    const b = await createPairing(depsWith(), 'alice', {})
    if (!a.ok || !b.ok) throw new Error('not created')
    expect(a.invitation.invitation_secret).toMatch(/^hbi_[A-Za-z0-9_-]{43}$/)
    expect(a.invitation.invitation_secret).not.toBe(b.invitation.invitation_secret)
  })
})

describe('redeemPairing', () => {
  test('hashes what it stores and maps the result to the completion body', async () => {
    const centralDb = fakeCentralDb()
    const result = await redeemPairing(depsWith(centralDb), validBody)
    expect(result).toEqual({
      completion: {
        label: 'Aurboda (aurboda.net)',
        receiver_url: 'https://aurboda.net/api/health-bridge/v1/batches',
        schema_id: 'health_bridge.receiver_pairing_completion.v1',
        schema_version: '1.0.0',
      },
      ok: true,
      username: 'alice',
    })
    const call = vi.mocked(centralDb.redeemHealthBridgeInvitation).mock.calls[0]?.[0] as unknown as Record<
      string,
      unknown
    >
    expect(call).toMatchObject({
      credential_hash: hashDeviceCredential(CREDENTIAL),
      device_limit: MAX_HEALTH_BRIDGE_DEVICES,
      installation_hash: hashInstallationId(INSTALLATION),
      now: NOW,
      platform: 'ios',
      secret_hash: hashInvitationSecret(SECRET),
    })
    const stored = JSON.stringify(call)
    expect(stored).not.toContain(SECRET)
    expect(stored).not.toContain(CREDENTIAL)
    expect(stored.toLowerCase()).not.toContain(INSTALLATION.toLowerCase())
  })

  test('passes the store’s refusal through', async () => {
    const centralDb = fakeCentralDb({
      redeemHealthBridgeInvitation: vi.fn(async () => ({ ok: false as const, reason: 'used' as const })),
    })
    expect(await redeemPairing(depsWith(centralDb), validBody)).toEqual({ ok: false, reason: 'used' })
  })

  const { invitation_secret: _secret, ...withoutSecret } = validBody
  test.each([
    ['no body', undefined, 'malformed'],
    ['an array', [validBody], 'malformed'],
    ['a missing secret', withoutSecret, 'malformed'],
    ['a manual code', { ...withoutSecret, invitation_code: 'ABCDE-FGHIJ-KLM' }, 'manual_code'],
    ['a code beside the secret', { ...validBody, invitation_code: 'ABCDE-FGHIJ-KLM' }, 'manual_code'],
    ['a malformed installation id', { ...validBody, installation_id: 'not-a-uuid' }, 'malformed'],
    ['a short credential', { ...validBody, device_credential: `hb_${'a'.repeat(42)}` }, 'malformed'],
    ['a credential without hb_', { ...validBody, device_credential: 'a'.repeat(50) }, 'malformed'],
    ['an extra key', { ...validBody, transport: 'direct' }, 'malformed'],
    ['a platform other than ios', { ...validBody, platform: 'android' }, 'malformed'],
    ['a non-string secret', { ...validBody, invitation_secret: 42 }, 'malformed'],
  ])('refuses %s without touching the store', async (_label, body, reason) => {
    const centralDb = fakeCentralDb()
    expect(await redeemPairing(depsWith(centralDb), body)).toEqual({ ok: false, reason })
    expect(centralDb.redeemHealthBridgeInvitation).not.toHaveBeenCalled()
  })
})

describe('listDevices and revokeDevice', () => {
  test('serialises the dates', async () => {
    const centralDb = fakeCentralDb({
      listHealthBridgeDevices: vi.fn(async () => [
        { id: DEVICE_ID, last_used_at: null, name: 'iPhone', paired_at: NOW, platform: 'ios' },
      ]),
    })
    expect(await listDevices(depsWith(centralDb), 'alice')).toEqual([
      { id: DEVICE_ID, last_used_at: null, name: 'iPhone', paired_at: NOW.toISOString(), platform: 'ios' },
    ])
  })

  test('revokes by id, and refuses a non-UUID without asking the store', async () => {
    const centralDb = fakeCentralDb()
    expect(await revokeDevice(depsWith(centralDb), 'alice', DEVICE_ID)).toEqual({
      id: DEVICE_ID,
      name: 'iPhone',
    })
    expect(centralDb.deleteHealthBridgeDevice).toHaveBeenCalledWith('alice', DEVICE_ID)
    expect(await revokeDevice(depsWith(centralDb), 'alice', 'nope')).toBeNull()
    expect(centralDb.deleteHealthBridgeDevice).toHaveBeenCalledTimes(1)
  })
})

describe('resolveHealthBridgeDevice', () => {
  const owner = (overrides: Partial<HealthBridgeDeviceOwner> = {}): HealthBridgeDeviceOwner => ({
    id: DEVICE_ID,
    installation_hash: hashInstallationId(INSTALLATION),
    last_used_at: null,
    sleep_reset_epoch: null,
    username: 'alice',
    ...overrides,
  })

  test.each([
    ['no header', undefined],
    ['an empty header', ''],
    ['Basic auth', `Basic ${CREDENTIAL}`],
    ['a malformed credential', 'Bearer hb_short'],
    ['an Aurboda API token', 'Bearer aur_pat_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'],
  ])('refuses %s without asking the store', async (_label, header) => {
    const centralDb = fakeCentralDb()
    expect(await resolveHealthBridgeDevice(depsWith(centralDb), header)).toBeNull()
    expect(centralDb.findHealthBridgeDeviceByCredentialHash).not.toHaveBeenCalled()
  })

  test('refuses an unknown credential', async () => {
    const centralDb = fakeCentralDb()
    expect(await resolveHealthBridgeDevice(depsWith(centralDb), `Bearer ${CREDENTIAL}`)).toBeNull()
    expect(centralDb.findHealthBridgeDeviceByCredentialHash).toHaveBeenCalledWith(
      hashDeviceCredential(CREDENTIAL),
    )
  })

  test('refuses a deleted user', async () => {
    const centralDb = fakeCentralDb({
      findHealthBridgeDeviceByCredentialHash: vi.fn(async () => owner({ username: 'gone' })),
    })
    expect(await resolveHealthBridgeDevice(depsWith(centralDb), `Bearer ${CREDENTIAL}`)).toBeNull()
  })

  test('resolves the device, in any case of the scheme, and touches it when never used', async () => {
    const centralDb = fakeCentralDb({ findHealthBridgeDeviceByCredentialHash: vi.fn(async () => owner()) })
    expect(await resolveHealthBridgeDevice(depsWith(centralDb), `bEaReR ${CREDENTIAL}`)).toEqual({
      id: DEVICE_ID,
      installation_hash: hashInstallationId(INSTALLATION),
      sleep_reset_epoch: null,
      username: 'alice',
    })
    expect(centralDb.touchHealthBridgeDevice).toHaveBeenCalledWith(DEVICE_ID)
  })

  test('touches last_used_at only when it is stale', async () => {
    const recent = fakeCentralDb({
      findHealthBridgeDeviceByCredentialHash: vi.fn(async () =>
        owner({ last_used_at: new Date(NOW.getTime() - 60_000) }),
      ),
    })
    await resolveHealthBridgeDevice(depsWith(recent), `Bearer ${CREDENTIAL}`)
    expect(recent.touchHealthBridgeDevice).not.toHaveBeenCalled()

    const stale = fakeCentralDb({
      findHealthBridgeDeviceByCredentialHash: vi.fn(async () =>
        owner({ last_used_at: new Date(NOW.getTime() - 10 * 60_000) }),
      ),
    })
    await resolveHealthBridgeDevice(depsWith(stale), `Bearer ${CREDENTIAL}`)
    expect(stale.touchHealthBridgeDevice).toHaveBeenCalledWith(DEVICE_ID)
  })

  test('a failed touch does not fail the request', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const centralDb = fakeCentralDb({
      findHealthBridgeDeviceByCredentialHash: vi.fn(async () => owner()),
      touchHealthBridgeDevice: vi.fn(async () => {
        throw new Error('down')
      }),
    })
    expect(await resolveHealthBridgeDevice(depsWith(centralDb), `Bearer ${CREDENTIAL}`)).not.toBeNull()
    await new Promise((resolve) => setImmediate(resolve))
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})
