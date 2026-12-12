import type { Queryable } from '../db/pool.ts'

/** Only hashes are stored: the invitation secret, the device credential and the installation id. */
export const CREATE_HEALTH_BRIDGE_INVITATIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS health_bridge_invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username VARCHAR(255) NOT NULL,
    device_name VARCHAR(100) NOT NULL,
    label VARCHAR(300) NOT NULL,
    receiver_url VARCHAR(600) NOT NULL,
    secret_hash CHAR(64) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    redeemed_at TIMESTAMPTZ,
    redeemed_installation_hash CHAR(64),
    redeemed_credential_hash CHAR(64)
  )
`

export const CREATE_HEALTH_BRIDGE_INVITATIONS_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_health_bridge_invitations_username ON health_bridge_invitations (username)'

export const CREATE_HEALTH_BRIDGE_DEVICES_TABLE = `
  CREATE TABLE IF NOT EXISTS health_bridge_devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username VARCHAR(255) NOT NULL,
    installation_hash CHAR(64) NOT NULL,
    credential_hash CHAR(64) NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    platform VARCHAR(20) NOT NULL,
    paired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,
    UNIQUE (username, installation_hash)
  )
`

/**
 * The newest sleep baseline reset the phone sent that replaced its sleeps (`v2:<epoch>`), or null. The app counts
 * its epochs up from Unix milliseconds, so they do not fit an INTEGER.
 */
export const ADD_HEALTH_BRIDGE_DEVICES_SLEEP_RESET_EPOCH =
  'ALTER TABLE health_bridge_devices ADD COLUMN IF NOT EXISTS sleep_reset_epoch BIGINT'

export interface NewHealthBridgeInvitation {
  username: string
  device_name: string
  label: string
  receiver_url: string
  secret_hash: string
  expires_at: Date
}

export interface HealthBridgeInvitationRow {
  id: string
  username: string
  expires_at: Date
}

export interface HealthBridgeDeviceRow {
  id: string
  name: string
  platform: string
  paired_at: Date
  last_used_at: Date | null
}

export interface HealthBridgeDeviceOwner {
  id: string
  username: string
  installation_hash: string
  last_used_at: Date | null
  sleep_reset_epoch: number | null
}

export interface HealthBridgeRedeem {
  secret_hash: string
  installation_hash: string
  credential_hash: string
  platform: string
  now: Date
  device_limit: number
  /** Asked inside the transaction, with the invitation row locked. */
  isDeletedUser: (username: string) => boolean
}

export type HealthBridgeRedeemRefusal =
  | 'unknown'
  | 'expired'
  | 'used'
  | 'deleted_user'
  | 'credential_taken'
  | 'too_many_devices'

export type HealthBridgeRedeemResult =
  | { ok: true; label: string; receiver_url: string; username: string }
  | { ok: false; reason: HealthBridgeRedeemRefusal; username?: string }

export interface HealthBridgeCentralApi {
  /**
   * Drops the user's expired unredeemed invitations, and redeemed ones older than a day, first.
   * Resolves undefined, storing nothing, when the user already has `limit` open invitations.
   */
  createHealthBridgeInvitationWithinLimit: (
    invitation: NewHealthBridgeInvitation,
    limit: number,
  ) => Promise<HealthBridgeInvitationRow | undefined>
  /** Single use: one transaction with the invitation row locked. */
  redeemHealthBridgeInvitation: (redeem: HealthBridgeRedeem) => Promise<HealthBridgeRedeemResult>
  /** Newest first. */
  listHealthBridgeDevices: (username: string) => Promise<HealthBridgeDeviceRow[]>
  /** Only the user's own device; resolves null when there is none with that id. */
  deleteHealthBridgeDevice: (username: string, id: string) => Promise<{ id: string; name: string } | null>
  findHealthBridgeDeviceByCredentialHash: (credentialHash: string) => Promise<HealthBridgeDeviceOwner | null>
  touchHealthBridgeDevice: (id: string) => Promise<void>
  /** Never lowers the stored epoch. */
  setHealthBridgeSleepResetEpoch: (id: string, epoch: number) => Promise<void>
}

const DEVICE_COLUMNS = 'id, name, platform, paired_at, last_used_at'

interface LockedInvitation {
  username: string
  device_name: string
  label: string
  receiver_url: string
  expires_at: Date
  redeemed_at: Date | null
  redeemed_installation_hash: string | null
  redeemed_credential_hash: string | null
}

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'

const redeemInTransaction = async (
  tx: Queryable,
  {
    secret_hash,
    installation_hash,
    credential_hash,
    platform,
    now,
    device_limit,
    isDeletedUser,
  }: HealthBridgeRedeem,
): Promise<HealthBridgeRedeemResult> => {
  const found = await tx.query<LockedInvitation>(
    `SELECT username, device_name, label, receiver_url, expires_at, redeemed_at,
            redeemed_installation_hash, redeemed_credential_hash
     FROM health_bridge_invitations WHERE secret_hash = $1 FOR UPDATE`,
    [secret_hash],
  )
  const invitation = found.rows[0]
  if (!invitation) return { ok: false, reason: 'unknown' }
  const { username, label, receiver_url } = invitation

  if (invitation.redeemed_at !== null) {
    const sameDevice =
      invitation.redeemed_installation_hash === installation_hash &&
      invitation.redeemed_credential_hash === credential_hash
    if (!sameDevice) return { ok: false, reason: 'used', username }
    const paired = await tx.query(
      'SELECT 1 FROM health_bridge_devices WHERE username = $1 AND installation_hash = $2 AND credential_hash = $3',
      [username, installation_hash, credential_hash],
    )
    return paired.rows.length > 0
      ? { label, ok: true, receiver_url, username }
      : { ok: false, reason: 'used', username }
  }

  if (invitation.expires_at.getTime() <= now.getTime()) return { ok: false, reason: 'expired', username }
  if (isDeletedUser(username)) return { ok: false, reason: 'deleted_user', username }

  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`health_bridge_devices:${username}`])
  const holder = await tx.query<{ username: string; installation_hash: string }>(
    'SELECT username, installation_hash FROM health_bridge_devices WHERE credential_hash = $1',
    [credential_hash],
  )
  const heldBy = holder.rows[0]
  if (heldBy && (heldBy.username !== username || heldBy.installation_hash !== installation_hash)) {
    return { ok: false, reason: 'credential_taken', username }
  }

  const existing = await tx.query<{ id: string }>(
    'SELECT id FROM health_bridge_devices WHERE username = $1 AND installation_hash = $2',
    [username, installation_hash],
  )
  if (existing.rows[0]) {
    await tx.query(
      `UPDATE health_bridge_devices
       SET credential_hash = $2, name = $3, platform = $4, last_used_at = NULL, paired_at = $5
       WHERE id = $1`,
      [existing.rows[0].id, credential_hash, invitation.device_name, platform, now],
    )
  } else {
    const counted = await tx.query<{ count: number }>(
      'SELECT COUNT(*)::integer AS count FROM health_bridge_devices WHERE username = $1',
      [username],
    )
    if ((counted.rows[0]?.count ?? 0) >= device_limit) {
      return { ok: false, reason: 'too_many_devices', username }
    }
    await tx.query(
      `INSERT INTO health_bridge_devices (username, installation_hash, credential_hash, name, platform, paired_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [username, installation_hash, credential_hash, invitation.device_name, platform, now],
    )
  }

  await tx.query(
    `UPDATE health_bridge_invitations
     SET redeemed_at = $2, redeemed_installation_hash = $3, redeemed_credential_hash = $4
     WHERE secret_hash = $1`,
    [secret_hash, now, installation_hash, credential_hash],
  )
  return { label, ok: true, receiver_url, username }
}

export const createHealthBridgeCentralApi = (
  getClient: () => Promise<Queryable>,
  withTransaction: <T>(fn: (tx: Queryable) => Promise<T>) => Promise<T>,
): HealthBridgeCentralApi => ({
  // The lock serialises one user's creates: under READ COMMITTED a count alone would let
  // concurrent creates all see room for one more.
  createHealthBridgeInvitationWithinLimit: (invitation, limit) =>
    withTransaction(async (tx) => {
      const { username } = invitation
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`health_bridge_invitations:${username}`])
      await tx.query(
        `DELETE FROM health_bridge_invitations
         WHERE username = $1
           AND ((redeemed_at IS NULL AND expires_at <= NOW())
             OR (redeemed_at IS NOT NULL AND redeemed_at < NOW() - INTERVAL '1 day'))`,
        [username],
      )
      const counted = await tx.query<{ count: number }>(
        `SELECT COUNT(*)::integer AS count FROM health_bridge_invitations
         WHERE username = $1 AND redeemed_at IS NULL AND expires_at > NOW()`,
        [username],
      )
      if ((counted.rows[0]?.count ?? 0) >= limit) return undefined
      const result = await tx.query<HealthBridgeInvitationRow>(
        `INSERT INTO health_bridge_invitations (username, device_name, label, receiver_url, secret_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, username, expires_at`,
        [
          username,
          invitation.device_name,
          invitation.label,
          invitation.receiver_url,
          invitation.secret_hash,
          invitation.expires_at,
        ],
      )
      return result.rows[0]!
    }),

  deleteHealthBridgeDevice: async (username, id) => {
    const client = await getClient()
    const result = await client.query<{ id: string; name: string }>(
      'DELETE FROM health_bridge_devices WHERE username = $1 AND id = $2 RETURNING id, name',
      [username, id],
    )
    return result.rows[0] ?? null
  },

  findHealthBridgeDeviceByCredentialHash: async (credentialHash) => {
    const client = await getClient()
    const result = await client.query<
      Omit<HealthBridgeDeviceOwner, 'sleep_reset_epoch'> & { epoch: string | null }
    >(
      `SELECT id, username, installation_hash, last_used_at, sleep_reset_epoch::text AS epoch
       FROM health_bridge_devices WHERE credential_hash = $1`,
      [credentialHash],
    )
    const row = result.rows[0]
    if (!row) return null
    const { epoch, ...device } = row
    return { ...device, sleep_reset_epoch: epoch === null ? null : Number(epoch) }
  },

  listHealthBridgeDevices: async (username) => {
    const client = await getClient()
    const result = await client.query<HealthBridgeDeviceRow>(
      `SELECT ${DEVICE_COLUMNS} FROM health_bridge_devices WHERE username = $1 ORDER BY paired_at DESC, id`,
      [username],
    )
    return result.rows
  },

  // A concurrent redeem that registered the same credential first wins the unique index.
  redeemHealthBridgeInvitation: async (redeem) => {
    try {
      return await withTransaction((tx) => redeemInTransaction(tx, redeem))
    } catch (error) {
      if (isUniqueViolation(error)) return { ok: false, reason: 'credential_taken' }
      throw error
    }
  },

  setHealthBridgeSleepResetEpoch: async (id, epoch) => {
    const client = await getClient()
    await client.query(
      'UPDATE health_bridge_devices SET sleep_reset_epoch = GREATEST(sleep_reset_epoch, $2::bigint) WHERE id = $1',
      [id, epoch],
    )
  },

  touchHealthBridgeDevice: async (id) => {
    const client = await getClient()
    await client.query('UPDATE health_bridge_devices SET last_used_at = NOW() WHERE id = $1', [id])
  },
})
