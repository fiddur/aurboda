import { z } from 'zod'

import { baseResponseSchema, iso8601DateTimeSchema, UUID_RE } from './common.ts'

export const HEALTH_BRIDGE_INVITATION_SCHEMA_ID = 'health_bridge.receiver_pairing_invitation.v2'
export const HEALTH_BRIDGE_INVITATION_SCHEMA_VERSION = '2.0.0'
export const HEALTH_BRIDGE_COMPLETION_SCHEMA_ID = 'health_bridge.receiver_pairing_completion.v1'
export const HEALTH_BRIDGE_COMPLETION_SCHEMA_VERSION = '1.0.0'
export const HEALTH_BRIDGE_CAPABILITIES_SCHEMA_ID = 'health_bridge.receiver_capabilities.v1'
export const HEALTH_BRIDGE_BATCH_SCHEMA_ID = 'health_bridge.batch.v1'

/** A device credential as the Health Bridge app generates it. */
export const HEALTH_BRIDGE_CREDENTIAL_RE = /^hb_[A-Za-z0-9_-]{43,253}$/

export const createHealthBridgePairingBodySchema = z
  .object({
    device_name: z.string().trim().min(1).max(100).optional().meta({
      description: 'Aurboda’s name for the device in the list of paired devices. Default "iPhone".',
    }),
    server_url: z.string().max(500).optional().meta({
      description:
        'The base URL the phone reaches this API at, e.g. `https://aurboda.net/api` or `http://192.168.1.10:8080/api`: http or https, no credentials, query or fragment. Defaults to the server’s configured API base URL. It only shapes this invitation.',
    }),
  })
  .meta({ description: 'Create a Health Bridge pairing invitation', id: 'CreateHealthBridgePairingBody' })

export type CreateHealthBridgePairingBody = z.infer<typeof createHealthBridgePairingBodySchema>

export const healthBridgePairingInvitationSchema = z
  .object({
    expires_at: z.string().meta({
      description: 'When the invitation expires, UTC with seconds and no fraction (`YYYY-MM-DDTHH:MM:SSZ`)',
    }),
    invitation_secret: z.string().meta({
      description:
        'The single-use secret the app redeems the invitation with. Shown once; only its hash is stored.',
    }),
    label: z
      .string()
      .meta({ description: 'What the app shows for the connection, e.g. "Aurboda (aurboda.net)"' }),
    receiver_url: z.string().meta({ description: 'Where the app uploads its batches' }),
    redeem_url: z.string().meta({ description: 'Where the app redeems the invitation' }),
    schema_id: z.literal(HEALTH_BRIDGE_INVITATION_SCHEMA_ID),
    schema_version: z.literal(HEALTH_BRIDGE_INVITATION_SCHEMA_VERSION),
  })
  .meta({
    description:
      'A Health Bridge receiver pairing invitation, exactly as the iPhone app reads it from the QR code or link. It contains a single-use secret.',
    id: 'HealthBridgePairingInvitation',
  })

export type HealthBridgePairingInvitation = z.infer<typeof healthBridgePairingInvitationSchema>

export const createHealthBridgePairingResponseSchema = baseResponseSchema
  .extend({
    expires_at: iso8601DateTimeSchema.meta({ description: 'When the invitation expires' }),
    invitation: healthBridgePairingInvitationSchema,
    link: z.string().meta({
      description:
        'The `healthbridge://pair?payload=…` link (base64url of the invitation JSON) to open on the iPhone or show as a QR code',
    }),
  })
  .meta({
    description:
      'A new pairing invitation. It contains a single-use secret, shown only in this response, and expires in 20 minutes.',
    id: 'CreateHealthBridgePairingResponse',
  })

export type CreateHealthBridgePairingResponse = z.infer<typeof createHealthBridgePairingResponseSchema>

export const healthBridgeDeviceSchema = z
  .object({
    id: z.uuid().meta({ description: 'Device id, used to revoke it' }),
    last_used_at: iso8601DateTimeSchema.nullable().meta({
      description: 'When the device last called the receiver (to within a few minutes), or null if never',
    }),
    name: z.string().meta({ description: 'Aurboda’s name for the device' }),
    paired_at: iso8601DateTimeSchema.meta({ description: 'When the device was (last) paired' }),
    platform: z.string().meta({ description: 'The platform the app reported, e.g. "ios"' }),
  })
  .meta({
    description: 'An iPhone paired with Health Bridge. Its credential is never listed.',
    id: 'HealthBridgeDevice',
  })

export type HealthBridgeDevice = z.infer<typeof healthBridgeDeviceSchema>

export const healthBridgeDevicesResponseSchema = baseResponseSchema
  .extend({
    devices: z.array(healthBridgeDeviceSchema).meta({ description: 'The paired devices, newest first' }),
  })
  .meta({
    description: 'The signed-in user’s paired Health Bridge devices',
    id: 'HealthBridgeDevicesResponse',
  })

export type HealthBridgeDevicesResponse = z.infer<typeof healthBridgeDevicesResponseSchema>

export const healthBridgeRedeemBodySchema = z
  .object({
    device_credential: z
      .string()
      .regex(HEALTH_BRIDGE_CREDENTIAL_RE)
      .meta({ description: 'The credential the app generated: `hb_` and 43 to 253 base64url characters' }),
    installation_id: z.string().regex(UUID_RE).meta({ description: 'The app installation’s UUID' }),
    invitation_code: z
      .string()
      .optional()
      .meta({ description: 'A manual pairing code. Aurboda issues none, so one is refused.' }),
    invitation_secret: z.string().optional().meta({ description: 'The invitation’s secret' }),
    platform: z.literal('ios'),
  })
  .strict()
  .meta({ description: 'The Health Bridge app redeeming a pairing invitation', id: 'HealthBridgeRedeemBody' })

export type HealthBridgeRedeemBody = z.infer<typeof healthBridgeRedeemBodySchema>

export const healthBridgePairingCompletionSchema = z
  .object({
    label: z.string().meta({ description: 'The invitation’s label' }),
    receiver_url: z.string().meta({ description: 'The invitation’s receiver URL, unchanged' }),
    schema_id: z.literal(HEALTH_BRIDGE_COMPLETION_SCHEMA_ID),
    schema_version: z.literal(HEALTH_BRIDGE_COMPLETION_SCHEMA_VERSION),
  })
  .meta({ description: 'A redeemed Health Bridge pairing', id: 'HealthBridgePairingCompletion' })

export type HealthBridgePairingCompletion = z.infer<typeof healthBridgePairingCompletionSchema>

export const healthBridgeCapabilitiesSchema = z
  .object({
    batch_schema_id: z.literal(HEALTH_BRIDGE_BATCH_SCHEMA_ID),
    nutrition_supported: z.boolean().meta({ description: 'Whether the receiver accepts nutrition records' }),
    schema_id: z.literal(HEALTH_BRIDGE_CAPABILITIES_SCHEMA_ID),
  })
  .meta({ description: 'What this Health Bridge receiver accepts', id: 'HealthBridgeCapabilities' })

export type HealthBridgeCapabilities = z.infer<typeof healthBridgeCapabilitiesSchema>

export const healthBridgeHealthSchema = z
  .object({
    local_first_default: z.boolean(),
    service: z.literal('health-bridge-receiver'),
    status: z.literal('ok'),
  })
  .meta({ description: 'The Health Bridge receiver’s health probe', id: 'HealthBridgeHealth' })

export type HealthBridgeHealth = z.infer<typeof healthBridgeHealthSchema>

export const healthBridgeErrorSchema = z
  .object({
    error: z.string().meta({
      description:
        'A Health Bridge protocol error code: `pairing_invitation_invalid`, `pairing_rate_limited` or `unauthorized`',
    }),
  })
  .meta({ description: 'A Health Bridge protocol error', id: 'HealthBridgeError' })

export type HealthBridgeError = z.infer<typeof healthBridgeErrorSchema>
