/**
 * What Oura, Strava, Withings and Wahoo send to the webhook endpoints and what they expect back: the subscription
 * checks and the event deliveries. The shapes are the providers'.
 */

import { z } from 'zod'

export const ouraWebhookChallengeQuerySchema = z
  .object({
    challenge: z.string().min(1).meta({ description: 'The challenge to echo back' }),
    verification_token: z.string().optional().meta({
      description:
        'The verification token this server subscribed with; checked when the server has one configured, which it has whenever the webhook is enabled',
    }),
  })
  .meta({ description: "Oura's subscription verification request", id: 'OuraWebhookChallengeQuery' })

export type OuraWebhookChallengeQuery = z.infer<typeof ouraWebhookChallengeQuerySchema>

export const ouraWebhookChallengeResponseSchema = z
  .object({ challenge: z.string().meta({ description: 'The challenge Oura sent' }) })
  .meta({ description: "The answer to Oura's verification request", id: 'OuraWebhookChallengeResponse' })

export type OuraWebhookChallengeResponse = z.infer<typeof ouraWebhookChallengeResponseSchema>

export const ouraWebhookBodySchema = z
  .object({
    data_type: z.string().meta({ description: 'Oura data type, e.g. daily_sleep' }),
    event_type: z.string().meta({ description: 'create or update' }),
    user_id: z.string().meta({ description: 'Oura user id' }),
  })
  .catchall(z.unknown())
  .meta({ description: 'An Oura webhook event; other fields Oura sends are ignored', id: 'OuraWebhookBody' })

export type OuraWebhookBody = z.infer<typeof ouraWebhookBodySchema>

export const webhookOkSchema = z
  .object({ status: z.literal('ok').meta({ description: 'Always ok' }) })
  .meta({ description: 'A webhook event acknowledged', id: 'WebhookOk' })

export type WebhookOk = z.infer<typeof webhookOkSchema>

export const stravaWebhookChallengeQuerySchema = z
  .object({
    'hub.challenge': z.string().meta({ description: 'The challenge to echo back' }),
    'hub.mode': z.literal('subscribe').meta({ description: 'Always subscribe' }),
    'hub.verify_token': z.string().meta({ description: "This server's verify token" }),
  })
  .meta({ description: "Strava's subscription validation request", id: 'StravaWebhookChallengeQuery' })

export type StravaWebhookChallengeQuery = z.infer<typeof stravaWebhookChallengeQuerySchema>

export const stravaWebhookChallengeResponseSchema = z
  .object({ 'hub.challenge': z.string().meta({ description: 'The challenge Strava sent' }) })
  .meta({
    description: "The answer to Strava's validation request",
    id: 'StravaWebhookChallengeResponse',
  })

export type StravaWebhookChallengeResponse = z.infer<typeof stravaWebhookChallengeResponseSchema>

export const stravaWebhookBodySchema = z
  .object({
    aspect_type: z.enum(['create', 'update', 'delete']).meta({ description: 'What happened to the object' }),
    event_time: z.number().int().meta({ description: 'Epoch seconds' }),
    object_id: z.number().int().meta({ description: 'Activity or athlete id (int64)', format: 'int64' }),
    object_type: z.enum(['activity', 'athlete']).meta({ description: 'What the event is about' }),
    owner_id: z.number().int().meta({ description: 'Athlete id (int64)', format: 'int64' }),
    subscription_id: z.number().int().meta({ description: "This server's Strava subscription" }),
    updates: z
      .record(z.string(), z.string())
      .optional()
      .meta({ description: 'The changed fields of an update (title, type, private, or authorized false)' }),
  })
  .meta({ description: 'A Strava webhook event', id: 'StravaWebhookBody' })

export type StravaWebhookBody = z.infer<typeof stravaWebhookBodySchema>

const unixSecondsSchema = z.coerce.number().int().nonnegative()

export const withingsNotifyQuerySchema = z
  .object({
    token: z.string().max(64).optional().meta({
      description:
        'The token of the user in the callback URL this server subscribed with; a notification without the right one is ignored',
    }),
  })
  .meta({ description: "The query of a Withings notification's callback URL", id: 'WithingsNotifyQuery' })

export type WithingsNotifyQuery = z.infer<typeof withingsNotifyQuerySchema>

/** Form fields arrive as strings; `userid` may also be a number in a JSON body. */
export const withingsNotifyBodySchema = z
  .object({
    action: z.string().optional().meta({ description: 'For appli 46: delete, unlink or update' }),
    appli: z.coerce.number().int().meta({ description: 'The notification category (1, 2, 4, 46, …)' }),
    enddate: unixSecondsSchema.optional().meta({ description: 'End of the changed range, unix seconds' }),
    startdate: unixSecondsSchema.optional().meta({ description: 'Start of the changed range, unix seconds' }),
    userid: z
      .union([z.string().min(1).max(64), z.number().int()])
      .transform(String)
      .meta({ description: 'The Withings user id' }),
  })
  .catchall(z.unknown())
  .meta({
    description:
      'A Withings data notification (form-encoded); unsigned, so it only names a user to sync. Other fields are ignored',
    id: 'WithingsNotifyBody',
  })

export type WithingsNotifyBody = z.input<typeof withingsNotifyBodySchema>

/** A null id is an absent one: coerced, it would be 0 and fail the whole event. */
const wahooWorkoutId = () =>
  z.coerce
    .number()
    .int()
    .positive()
    .nullable()
    .transform((id) => id ?? undefined)
    .optional()

export const wahooWebhookBodySchema = z
  .object({
    event: z.string().optional().meta({ description: 'The event type; only workout_summary is acted on' }),
    event_type: z.string().optional().meta({ description: 'The event type, as some deliveries name it' }),
    user: z
      .object({
        id: z
          .union([z.number().int(), z.string().min(1).max(64)])
          .transform(String)
          .meta({ description: 'The Wahoo user id' }),
      })
      .catchall(z.unknown())
      .optional(),
    webhook_token: z
      .string()
      .optional()
      .meta({ description: "The webhook token set in the Wahoo app, which must match this server's" }),
    workout_summary: z
      .object({
        file: z
          .object({
            url: z.string().nullable().optional().meta({ description: "The FIT file on Wahoo's CDN" }),
          })
          .catchall(z.unknown())
          .nullable()
          .optional(),
        id: z.number().int().optional().meta({ description: 'The workout summary id' }),
        workout: z
          .object({
            id: wahooWorkoutId().meta({ description: 'The workout id' }),
            name: z.string().nullable().optional().meta({ description: 'The workout name' }),
          })
          .catchall(z.unknown())
          .nullable()
          .optional(),
        workout_id: wahooWorkoutId().meta({
          description: 'The workout id, as some deliveries name it; read before `workout.id`',
        }),
      })
      .catchall(z.unknown())
      .nullable()
      .optional(),
  })
  .catchall(z.unknown())
  .meta({
    description: 'A Wahoo webhook event (JSON); other fields, such as the summary metrics, are ignored',
    id: 'WahooWebhookBody',
  })

export type WahooWebhookBody = z.input<typeof wahooWebhookBodySchema>
