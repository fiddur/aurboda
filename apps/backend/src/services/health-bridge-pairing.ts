import {
  HEALTH_BRIDGE_COMPLETION_SCHEMA_ID,
  HEALTH_BRIDGE_COMPLETION_SCHEMA_VERSION,
  HEALTH_BRIDGE_CREDENTIAL_RE,
  HEALTH_BRIDGE_INVITATION_SCHEMA_ID,
  HEALTH_BRIDGE_INVITATION_SCHEMA_VERSION,
  type HealthBridgeDevice,
  type HealthBridgePairingCompletion,
  type HealthBridgePairingInvitation,
  healthBridgeRedeemBodySchema,
  UUID_RE,
} from '@aurboda/api-spec'
import { createHash, randomBytes } from 'node:crypto'

import type {
  HealthBridgeCentralApi,
  HealthBridgeDeviceRow,
  HealthBridgeRedeemRefusal,
} from './central-health-bridge.ts'

export const HEALTH_BRIDGE_INVITATION_TTL_MS = 20 * 60 * 1000
export const MAX_OPEN_HEALTH_BRIDGE_INVITATIONS = 10
export const MAX_HEALTH_BRIDGE_DEVICES = 20
export const DEFAULT_HEALTH_BRIDGE_DEVICE_NAME = 'iPhone'
export const MAX_SERVER_URL_LENGTH = 500
/** DNS's limit; with it the label (`Aurboda (<host>)`) fits its column. */
export const MAX_SERVER_HOSTNAME_LENGTH = 253
/** A device uploading every few minutes must not write its row every time. */
export const HEALTH_BRIDGE_LAST_USED_RESOLUTION_MS = 5 * 60 * 1000

const INVITATION_SECRET_PREFIX = 'hbi_'

export interface HealthBridgePairingDeps {
  centralDb: HealthBridgeCentralApi
  now: () => Date
  /** The API base URL the server is configured with (`API_BASE_URL`), the default `server_url`. */
  apiBaseUrl: string
  isDeletedUser: (username: string) => boolean
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

export const hashInvitationSecret = (secret: string): string => sha256(secret)

export const hashDeviceCredential = (credential: string): string => sha256(credential)

/** Part 2 hashes the installation id a batch names and compares it with the stored one. */
export const hashInstallationId = (installationId: string): string =>
  sha256(`health-bridge:installation:${installationId.toLowerCase()}`)

export const isHealthBridgeCredential = (token: string): boolean => HEALTH_BRIDGE_CREDENTIAL_RE.test(token)

export const normaliseServerUrl = (input: string): { ok: true; url: string } | { ok: false } => {
  const trimmed = input.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_SERVER_URL_LENGTH) return { ok: false }
  if (trimmed.includes('?') || trimmed.includes('#')) return { ok: false }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { ok: false }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false }
  if (!url.hostname || url.username || url.password) return { ok: false }
  if (url.hostname.length > MAX_SERVER_HOSTNAME_LENGTH) return { ok: false }
  // Parsing can lengthen the input (percent-encoding), so the cap is checked again on what is stored.
  const normalised = `${url.origin}${url.pathname}`.replace(/\/+$/, '')
  return normalised.length > MAX_SERVER_URL_LENGTH ? { ok: false } : { ok: true, url: normalised }
}

/** `YYYY-MM-DDTHH:MM:SSZ`: the app's decoder takes no fraction of a second. */
export const formatProtocolTime = (date: Date): string => `${date.toISOString().slice(0, 19)}Z`

const wholeSeconds = (date: Date): Date => new Date(Math.floor(date.getTime() / 1000) * 1000)

export const receiverUrl = (base: string): string => `${base}/health-bridge/v1/batches`

export const pairingLabel = (base: string): string => `Aurboda (${new URL(base).hostname})`

export const buildInvitation = ({
  expires_at,
  secret,
  server_url,
}: {
  server_url: string
  secret: string
  expires_at: Date
}): HealthBridgePairingInvitation => ({
  schema_id: HEALTH_BRIDGE_INVITATION_SCHEMA_ID,
  schema_version: HEALTH_BRIDGE_INVITATION_SCHEMA_VERSION,
  label: pairingLabel(server_url),
  receiver_url: receiverUrl(server_url),
  redeem_url: `${server_url}/health-bridge/v1/pairing/redeem`,
  invitation_secret: secret,
  expires_at: formatProtocolTime(expires_at),
})

export const pairingLink = (invitation: HealthBridgePairingInvitation): string =>
  `healthbridge://pair?payload=${Buffer.from(JSON.stringify(invitation), 'utf8').toString('base64url')}`

const generateInvitationSecret = (): string =>
  INVITATION_SECRET_PREFIX + randomBytes(32).toString('base64url')

export type CreatePairingResult =
  | { ok: true; invitation: HealthBridgePairingInvitation; link: string; expires_at: string }
  | { ok: false; reason: 'invalid_server_url' | 'too_many' }

export const CREATE_PAIRING_ERRORS = {
  invalid_server_url:
    'server_url must be an http or https URL with a host and no credentials, query or fragment, at most 500 characters',
  too_many: `Too many open pairing invitations. Wait for one to expire.`,
} as const

export const createPairing = async (
  deps: Pick<HealthBridgePairingDeps, 'apiBaseUrl' | 'centralDb' | 'now'>,
  username: string,
  { device_name, server_url }: { device_name?: string; server_url?: string },
  generateSecret: () => string = generateInvitationSecret,
): Promise<CreatePairingResult> => {
  const base = normaliseServerUrl(server_url ?? deps.apiBaseUrl)
  if (!base.ok) return { ok: false, reason: 'invalid_server_url' }
  const secret = generateSecret()
  const expiresAt = wholeSeconds(new Date(deps.now().getTime() + HEALTH_BRIDGE_INVITATION_TTL_MS))
  const invitation = buildInvitation({ expires_at: expiresAt, secret, server_url: base.url })
  const row = await deps.centralDb.createHealthBridgeInvitationWithinLimit(
    {
      device_name: device_name?.trim() || DEFAULT_HEALTH_BRIDGE_DEVICE_NAME,
      expires_at: expiresAt,
      label: invitation.label,
      receiver_url: invitation.receiver_url,
      secret_hash: hashInvitationSecret(secret),
      username,
    },
    MAX_OPEN_HEALTH_BRIDGE_INVITATIONS,
  )
  if (!row) return { ok: false, reason: 'too_many' }
  return { expires_at: expiresAt.toISOString(), invitation, link: pairingLink(invitation), ok: true }
}

export type RedeemRefusal = HealthBridgeRedeemRefusal | 'malformed' | 'manual_code'

export type RedeemPairingResult =
  | { ok: true; completion: HealthBridgePairingCompletion; username: string }
  | { ok: false; reason: RedeemRefusal; username?: string }

/** Every refusal answers the same to the app; `reason` is for logs and tests only. */
export const redeemPairing = async (
  deps: Pick<HealthBridgePairingDeps, 'centralDb' | 'isDeletedUser' | 'now'>,
  body: unknown,
): Promise<RedeemPairingResult> => {
  const parsed = healthBridgeRedeemBodySchema.safeParse(body)
  if (!parsed.success) return { ok: false, reason: 'malformed' }
  const { device_credential, installation_id, invitation_code, invitation_secret, platform } = parsed.data
  if (invitation_code !== undefined) return { ok: false, reason: 'manual_code' }
  if (invitation_secret === undefined) return { ok: false, reason: 'malformed' }

  const result = await deps.centralDb.redeemHealthBridgeInvitation({
    credential_hash: hashDeviceCredential(device_credential),
    device_limit: MAX_HEALTH_BRIDGE_DEVICES,
    installation_hash: hashInstallationId(installation_id),
    isDeletedUser: deps.isDeletedUser,
    now: deps.now(),
    platform,
    secret_hash: hashInvitationSecret(invitation_secret),
  })
  if (!result.ok) return result
  return {
    completion: {
      label: result.label,
      receiver_url: result.receiver_url,
      schema_id: HEALTH_BRIDGE_COMPLETION_SCHEMA_ID,
      schema_version: HEALTH_BRIDGE_COMPLETION_SCHEMA_VERSION,
    },
    ok: true,
    username: result.username,
  }
}

const serializeDevice = (row: HealthBridgeDeviceRow): HealthBridgeDevice => ({
  id: row.id,
  last_used_at: row.last_used_at?.toISOString() ?? null,
  name: row.name,
  paired_at: row.paired_at.toISOString(),
  platform: row.platform,
})

export const listDevices = async (
  deps: Pick<HealthBridgePairingDeps, 'centralDb'>,
  username: string,
): Promise<HealthBridgeDevice[]> =>
  (await deps.centralDb.listHealthBridgeDevices(username)).map(serializeDevice)

/** The revoked device's id and name, or null when the user has no device with that id. */
export const revokeDevice = async (
  deps: Pick<HealthBridgePairingDeps, 'centralDb'>,
  username: string,
  id: string,
): Promise<{ id: string; name: string } | null> =>
  UUID_RE.test(id) ? deps.centralDb.deleteHealthBridgeDevice(username, id) : null

export interface ResolvedHealthBridgeDevice {
  id: string
  username: string
  installation_hash: string
  /** The newest sleep baseline reset epoch the phone sent and Aurboda recorded, or null. */
  sleep_reset_epoch: number | null
}

const BEARER = /^bearer +(\S+)$/i

/** The device an `Authorization: Bearer <device credential>` header names, or null. */
export const resolveHealthBridgeDevice = async (
  deps: Pick<HealthBridgePairingDeps, 'centralDb' | 'isDeletedUser' | 'now'>,
  authorization: string | undefined,
): Promise<ResolvedHealthBridgeDevice | null> => {
  const credential = authorization?.trim().match(BEARER)?.[1]
  if (!credential || !isHealthBridgeCredential(credential)) return null
  const found = await deps.centralDb.findHealthBridgeDeviceByCredentialHash(hashDeviceCredential(credential))
  if (!found || deps.isDeletedUser(found.username)) return null
  const stale =
    found.last_used_at === null ||
    deps.now().getTime() - found.last_used_at.getTime() > HEALTH_BRIDGE_LAST_USED_RESOLUTION_MS
  if (stale) {
    deps.centralDb.touchHealthBridgeDevice(found.id).catch((err: unknown) => {
      console.error('Failed to record Health Bridge device use:', err)
    })
  }
  return {
    id: found.id,
    installation_hash: found.installation_hash,
    sleep_reset_epoch: found.sleep_reset_epoch,
    username: found.username,
  }
}
