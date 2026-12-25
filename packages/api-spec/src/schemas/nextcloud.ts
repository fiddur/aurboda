import { z } from 'zod'

import { baseResponseSchema } from './common.ts'
import { providerSyncStatusSchema } from './sync.ts'

const serverUrlSchema = z.string().meta({
  description: 'The address of the connected Nextcloud',
  example: 'https://cloud.example.org',
})

const loginNameSchema = z.string().meta({ description: 'The name the user signed in to Nextcloud with' })

const loginUrlSchema = z.string().meta({
  description: 'The page to open in a browser to sign in at Nextcloud and allow Aurboda',
})

const loginExpiresAtSchema = z.iso
  .datetime()
  .meta({ description: 'When the sign-in expires, 20 minutes after it was started' })

export const nextcloudPendingLoginSchema = z
  .object({ expires_at: loginExpiresAtSchema, login_url: loginUrlSchema })
  .meta({
    description: 'A sign-in that was started and is not finished yet',
    id: 'NextcloudPendingLogin',
  })

export type NextcloudPendingLogin = z.infer<typeof nextcloudPendingLoginSchema>

export const nextcloudConnectionResponseSchema = baseResponseSchema
  .extend({
    connected: z.boolean().meta({ description: 'Whether a Nextcloud account is connected' }),
    login_name: loginNameSchema.optional(),
    pending_login: nextcloudPendingLoginSchema.optional(),
    server_url: serverUrlSchema.optional(),
  })
  .meta({
    description: 'The Nextcloud connection, and a sign-in waiting to be finished',
    id: 'NextcloudConnectionResponse',
  })

export type NextcloudConnectionResponse = z.infer<typeof nextcloudConnectionResponseSchema>

export const startNextcloudLoginBodySchema = z
  .object({
    server_url: z.string().trim().min(1).max(2000).meta({
      description:
        'The address of the Nextcloud server, as in the browser. Without a scheme it is read as https; a page of it, such as its login page, is cut back to the server',
      example: 'https://cloud.example.org',
    }),
  })
  .meta({ description: 'The Nextcloud server to sign in to', id: 'StartNextcloudLoginBody' })

export type StartNextcloudLoginBody = z.infer<typeof startNextcloudLoginBodySchema>

export const nextcloudLoginResponseSchema = baseResponseSchema
  .extend({ expires_at: loginExpiresAtSchema, login_url: loginUrlSchema })
  .meta({ description: 'A started sign-in at Nextcloud', id: 'NextcloudLoginResponse' })

export type NextcloudLoginResponse = z.infer<typeof nextcloudLoginResponseSchema>

export const nextcloudLoginStatusSchema = z.enum(['pending', 'connected', 'expired', 'not_started']).meta({
  description:
    'pending: the user has not finished signing in at Nextcloud; connected: they have, and the connection is stored; expired: the 20 minutes passed, start again; not_started: no sign-in is waiting',
  id: 'NextcloudLoginStatus',
})

export type NextcloudLoginStatus = z.infer<typeof nextcloudLoginStatusSchema>

export const nextcloudLoginPollResponseSchema = baseResponseSchema
  .extend({
    connected: z.boolean().meta({
      description: 'Whether a Nextcloud account is connected, also one from before this sign-in',
    }),
    login_name: loginNameSchema.optional(),
    server_url: serverUrlSchema.optional(),
    status: nextcloudLoginStatusSchema,
  })
  .meta({ description: 'How far the sign-in at Nextcloud has come', id: 'NextcloudLoginPollResponse' })

export type NextcloudLoginPollResponse = z.infer<typeof nextcloudLoginPollResponseSchema>

export const nextcloudDisconnectResponseSchema = baseResponseSchema
  .extend({
    revoked: z.boolean().meta({
      description:
        'Whether the app password no longer works at Nextcloud. When false for a connected account, remove the app password named Aurboda in the security settings of Nextcloud by hand',
    }),
  })
  .meta({ description: 'The outcome of disconnecting Nextcloud', id: 'NextcloudDisconnectResponse' })

export type NextcloudDisconnectResponse = z.infer<typeof nextcloudDisconnectResponseSchema>

export const nextcloudCalendarSchema = z
  .object({
    color: z.string().optional().meta({ description: 'Its colour in Nextcloud', example: '#0082c9' }),
    display_name: z.string().meta({ description: 'Its name in Nextcloud' }),
    error: z.string().optional().meta({ description: 'Why its last sync failed' }),
    href: z.string().meta({
      description: 'Its path on the Nextcloud server, which identifies it',
      example: '/remote.php/dav/calendars/alice/personal/',
    }),
    last_synced_at: z.iso.datetime().optional().meta({ description: 'When it was last read' }),
    missing: z.boolean().optional().meta({
      description: 'True for a selected calendar that is no longer on Nextcloud',
    }),
    name: z.string().optional().meta({
      description: 'For a selected calendar, the calendar name its events carry in Aurboda',
    }),
    selected: z.boolean().meta({ description: 'Whether it is synced' }),
  })
  .meta({ description: 'A calendar of the connected Nextcloud account', id: 'NextcloudCalendar' })

export type NextcloudCalendar = z.infer<typeof nextcloudCalendarSchema>

export const nextcloudCalendarsResponseSchema = baseResponseSchema
  .extend({ data: z.array(nextcloudCalendarSchema) })
  .meta({ description: 'The calendars of the Nextcloud account', id: 'NextcloudCalendarsResponse' })

export type NextcloudCalendarsResponse = z.infer<typeof nextcloudCalendarsResponseSchema>

export const setNextcloudCalendarsBodySchema = z
  .object({
    hrefs: z.array(z.string().min(1).max(2000)).max(200).meta({
      description:
        'The `href` of every calendar to sync: the whole selection, so one left out is no longer synced',
    }),
  })
  .meta({ description: 'The Nextcloud calendars to sync', id: 'SetNextcloudCalendarsBody' })

export type SetNextcloudCalendarsBody = z.infer<typeof setNextcloudCalendarsBodySchema>

export const nextcloudSyncStartSchema = z.enum(['syncing', 'not_connected', 'already_syncing']).meta({
  description:
    'syncing: a sync started in the background; not_connected: no Nextcloud account is connected; already_syncing: a sync is running already',
  id: 'NextcloudSyncStart',
})

export type NextcloudSyncStart = z.infer<typeof nextcloudSyncStartSchema>

export const nextcloudSyncResponseSchema = baseResponseSchema
  .extend({ status: nextcloudSyncStartSchema.optional() })
  .meta({ description: 'Whether a Nextcloud sync started', id: 'NextcloudSyncResponse' })

export type NextcloudSyncResponse = z.infer<typeof nextcloudSyncResponseSchema>

export const nextcloudSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Nextcloud sync states' }),
  })
  .meta({ description: 'The Nextcloud sync status', id: 'NextcloudSyncStatusResponse' })

export type NextcloudSyncStatusResponse = z.infer<typeof nextcloudSyncStatusResponseSchema>
