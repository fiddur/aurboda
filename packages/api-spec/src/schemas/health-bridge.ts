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
        'A Health Bridge protocol error: `pairing_invitation_invalid`, `pairing_rate_limited`, `unauthorized`, `source_principal_mismatch` or `internal_error`; the batch upload also answers `payload too large`, `payload does not match health_bridge.batch.v1 schema` and `records could not be stored`',
    }),
  })
  .meta({ description: 'A Health Bridge protocol error', id: 'HealthBridgeError' })

export type HealthBridgeError = z.infer<typeof healthBridgeErrorSchema>

export const MAX_HEALTH_BRIDGE_BATCH_BYTES = 5_000_000
const MAX_BATCH_ENTRIES = 50_000
const MAX_TEXT = 500
const MAX_CURSOR_VALUE = 200_000
const MAX_METADATA_KEYS = 100
const MAX_METADATA_VALUE = 2000

/** Lenient after the dot: the app names a phone's sleep source by its installation id, which iOS writes in capitals. */
export const HEALTH_BRIDGE_SOURCE_KEY_RE = /^(synthetic|apple_health)\.[A-Za-z0-9_.-]+$/
export const HEALTH_BRIDGE_CLIENT_RECORD_ID_RE = /^(synthetic|hk)-[a-z0-9-]+$/
const TYPE_CODE_RE = /^[a-z][a-z0-9_]*$/
const PROTOCOL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

const isRealTime = (value: string): boolean => {
  const ms = Date.parse(value)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19)
}

const text = (description: string) => z.string().max(MAX_TEXT).meta({ description })

const protocolTimeSchema = z
  .string()
  .regex(PROTOCOL_TIME_RE)
  .refine(isRealTime, 'Not a real time')
  .meta({ description: 'UTC, `YYYY-MM-DDTHH:MM:SSZ`, optionally with a fraction of a second' })

const sourceKeySchema = z
  .string()
  .max(MAX_TEXT)
  .regex(HEALTH_BRIDGE_SOURCE_KEY_RE)
  .meta({ description: 'The source, e.g. `apple_health.phone`' })

const clientRecordIdSchema = z
  .string()
  .max(MAX_TEXT)
  .regex(HEALTH_BRIDGE_CLIENT_RECORD_ID_RE)
  .meta({ description: 'The app’s stable id of the record, e.g. `hk-…`' })

const typeCodeSchema = (description: string) =>
  z.string().max(MAX_TEXT).regex(TYPE_CODE_RE).meta({ description })

const entries = <T extends z.ZodType>(item: T, description: string) =>
  z.array(item).max(MAX_BATCH_ENTRIES).meta({ description })

const windowSchema = z
  .object({ end_time: protocolTimeSchema, start_time: protocolTimeSchema })
  .meta({ description: 'A time window', id: 'HealthBridgeWindow' })

const healthBridgeSourceSchema = z
  .object({
    bundle_id: text('The app bundle that wrote the data').optional(),
    device_model: text('The device model').optional(),
    kind: z.enum(['phone', 'watch', 'app', 'manual']),
    name: text('What the source is called'),
    source_key: sourceKeySchema,
  })
  .meta({ description: 'A source the batch’s records come from', id: 'HealthBridgeSource' })

const healthBridgeHealthTypeSchema = z
  .object({
    aliases: z.array(text('Another name of the type')).max(MAX_BATCH_ENTRIES),
    category: text('The app’s category of the type'),
    default_unit: text('The unit the app sends the type in'),
    display_name: text('What the type is called'),
    sensitivity: text('How sensitive the app considers the type'),
    type_code: typeCodeSchema('The type, e.g. `heart_rate`'),
  })
  .meta({ description: 'A type of health sample the batch holds', id: 'HealthBridgeHealthType' })

const healthBridgeSampleSchema = z
  .object({
    client_record_id: clientRecordIdSchema,
    end_time: protocolTimeSchema,
    metadata: z
      .record(z.string().max(MAX_TEXT), z.string().max(MAX_METADATA_VALUE))
      .refine((metadata) => Object.keys(metadata).length <= MAX_METADATA_KEYS, 'Too many metadata keys')
      .default({})
      .meta({
        description:
          'Strings about the sample, e.g. `sample_kind` (`raw_quantity` or `daily_aggregate`), `calendar_day`, `time_zone_identifier`, `aggregation`',
      }),
    source_key: sourceKeySchema,
    start_time: protocolTimeSchema,
    type_code: typeCodeSchema('One of the batch’s health types'),
    unit: text('The value’s unit'),
    value: z.number().meta({ description: 'The value, a finite number' }),
  })
  .meta({ description: 'A health sample, or a completed day’s total', id: 'HealthBridgeSample' })

const nonNegative = (description: string) => z.number().min(0).meta({ description })

const healthBridgeWorkoutSchema = z
  .object({
    client_record_id: clientRecordIdSchema,
    distance_meters: nonNegative('Distance in metres').optional(),
    duration_seconds: nonNegative('Duration in seconds'),
    end_time: protocolTimeSchema,
    energy_kcal: nonNegative('Energy in kcal').optional(),
    source_key: sourceKeySchema,
    start_time: protocolTimeSchema,
    workout_type: z.string().min(1).max(MAX_TEXT).meta({ description: 'The workout type, e.g. `running`' }),
  })
  .meta({ description: 'A workout', id: 'HealthBridgeWorkout' })

const healthBridgeStageIntervalSchema = z
  .object({
    end_time: protocolTimeSchema,
    stage: z.enum(['in_bed', 'awake', 'core', 'deep', 'rem']),
    start_time: protocolTimeSchema,
  })
  .meta({ description: 'A sleep stage interval', id: 'HealthBridgeStageInterval' })

const healthBridgeSleepSessionSchema = z
  .object({
    client_record_id: clientRecordIdSchema,
    end_time: protocolTimeSchema,
    source_key: sourceKeySchema,
    stage_intervals: entries(healthBridgeStageIntervalSchema, 'The stages, inside the session'),
    start_time: protocolTimeSchema,
  })
  .meta({ description: 'A night’s sleep', id: 'HealthBridgeSleepSession' })

const healthBridgeDeletedRecordSchema = z
  .object({
    client_record_id: clientRecordIdSchema,
    deleted_at: protocolTimeSchema,
    record_family: z.enum(['sample', 'workout', 'sleep_session']),
    source_key: sourceKeySchema,
  })
  .meta({ description: 'A record deleted in Apple Health', id: 'HealthBridgeDeletedRecord' })

const healthBridgeCursorSchema = z
  .object({
    cursor_kind: text('The kind of cursor, e.g. `anchored_sleep_baseline_reset`'),
    cursor_value: z.string().max(MAX_CURSOR_VALUE).meta({ description: 'Its value' }),
    source_key: sourceKeySchema,
  })
  .meta({ description: 'The app’s sync bookkeeping', id: 'HealthBridgeCursor' })

const batchObjectSchema = z.object({
  deleted_records: entries(healthBridgeDeletedRecordSchema, 'Records deleted in Apple Health'),
  export_window: windowSchema,
  generated_at: protocolTimeSchema,
  health_types: entries(healthBridgeHealthTypeSchema, 'The sample types the batch holds').min(1),
  samples: entries(healthBridgeSampleSchema, 'Health samples and completed days’ totals'),
  schema_id: z.literal(HEALTH_BRIDGE_BATCH_SCHEMA_ID),
  schema_version: z.string().regex(/^1\.\d+\.\d+$/),
  sleep_sessions: entries(healthBridgeSleepSessionSchema, 'Nights of sleep'),
  sources: entries(healthBridgeSourceSchema, 'The sources of the records').min(1),
  sync: z
    .object({
      cursors: entries(healthBridgeCursorSchema, 'The app’s cursors'),
      sync_window: windowSchema,
    })
    .meta({ description: 'The app’s sync state', id: 'HealthBridgeSync' }),
  workouts: entries(healthBridgeWorkoutSchema, 'Workouts'),
})

const millis = (value: string): number => Date.parse(value)

type Issue = { path: (string | number)[]; message: string }

const ordered = (path: (string | number)[], item: { start_time: string; end_time: string }): Issue[] =>
  millis(item.end_time) < millis(item.start_time) ? [{ message: 'end_time is before start_time', path }] : []

const batchIssues = (batch: z.infer<typeof batchObjectSchema>): Issue[] => {
  return [
    ...ordered(['export_window'], batch.export_window),
    ...ordered(['sync', 'sync_window'], batch.sync.sync_window),
    ...batch.samples.flatMap((sample, i) => ordered(['samples', i], sample)),
    ...batch.workouts.flatMap((workout, i) => ordered(['workouts', i], workout)),
    ...batch.sleep_sessions.flatMap((session, i) => [
      ...ordered(['sleep_sessions', i], session),
      ...session.stage_intervals.flatMap((stage, j) => {
        const path = ['sleep_sessions', i, 'stage_intervals', j]
        const outside =
          millis(stage.start_time) < millis(session.start_time) ||
          millis(stage.end_time) > millis(session.end_time)
        return [
          ...ordered(path, stage),
          ...(outside ? [{ message: 'The stage lies outside its session', path }] : []),
        ]
      }),
    ]),
  ]
}

export const healthBridgeBatchSchema = batchObjectSchema
  .superRefine((batch, ctx) => {
    for (const issue of batchIssues(batch)) ctx.addIssue({ code: 'custom', ...issue })
  })
  .meta({
    description:
      'A `health_bridge.batch.v1` upload from the Health Bridge iPhone app: what it read from Apple Health since its last upload',
    id: 'HealthBridgeBatch',
  })

export type HealthBridgeBatch = z.infer<typeof healthBridgeBatchSchema>
export type HealthBridgeBatchSample = HealthBridgeBatch['samples'][number]
export type HealthBridgeBatchWorkout = HealthBridgeBatch['workouts'][number]
export type HealthBridgeBatchSleepSession = HealthBridgeBatch['sleep_sessions'][number]
export type HealthBridgeBatchDeletedRecord = HealthBridgeBatch['deleted_records'][number]

const count = (description: string) => z.number().int().min(0).meta({ description })

export const healthBridgeBatchReceiptSchema = z
  .object({
    deleted_record_count: count('Entries in `deleted_records`'),
    health_type_count: count('Entries in `health_types`'),
    sample_count: count('Entries in `samples`'),
    sleep_session_count: count('Entries in `sleep_sessions`'),
    source: z.literal('receiver'),
    source_count: count('Entries in `sources`'),
    status: z.literal('succeeded'),
    sync_cursor_count: count('Entries in `sync.cursors`'),
    workout_count: count('Entries in `workouts`'),
  })
  .meta({ description: 'A stored Health Bridge batch', id: 'HealthBridgeBatchReceipt' })

export type HealthBridgeBatchReceipt = z.infer<typeof healthBridgeBatchReceiptSchema>

export const healthBridgeSleepBaselineConflictSchema = z
  .object({
    error: z.literal('sleep_baseline_reset_epoch_conflict'),
    minimum_reset_epoch: z
      .number()
      .int()
      .meta({ description: 'The reset epoch Aurboda has; a reset must carry at least this one' }),
  })
  .meta({
    description: 'A sleep baseline reset older than the one this phone already sent',
    id: 'HealthBridgeSleepBaselineConflict',
  })

export type HealthBridgeSleepBaselineConflict = z.infer<typeof healthBridgeSleepBaselineConflictSchema>
