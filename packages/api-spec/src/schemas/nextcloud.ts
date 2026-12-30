import { z } from 'zod'

import { baseResponseSchema } from './common.ts'
import { notifyDaysSchema, PERSON_NOTIFY_DAYS_MAX, personDateKindSchema } from './people.ts'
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

export const contactDateSchema = z
  .object({
    date: z.string().meta({
      description: '`YYYY-MM-DD`, or `--MM-DD` when the contact has no year',
      example: '1990-04-12',
    }),
    key: z.string().meta({
      description: 'What tells the date from the others of the contact: `birthday`, or `date:` and its label',
      example: 'date:anniversary',
    }),
    kind: personDateKindSchema,
    label: z.string().meta({ description: '`Birthday` for the birthday', example: 'Anniversary' }),
  })
  .meta({ description: 'A yearly date of a contact', id: 'ContactDate' })

export type ContactDate = z.infer<typeof contactDateSchema>

const personRefSchema = z
  .object({ id: z.string().uuid(), name: z.string() })
  .meta({ id: 'ContactPersonRef', description: 'A person, by id and name' })

const addressbookHrefSchema = z.string().meta({
  description: 'The path of its address book on the Nextcloud server',
  example: '/remote.php/dav/addressbooks/users/alice/contacts/',
})

const contactUidSchema = z.string().meta({
  description: 'The `UID` of the contact, which identifies it within its address book',
})

export const nextcloudContactSchema = z
  .object({
    addressbook_href: addressbookHrefSchema,
    addressbook_name: z.string().meta({ description: 'The name of its address book' }),
    dates: z.array(contactDateSchema).meta({
      description:
        'Its birthday, anniversaries and other labelled dates; one that is no whole date is left out',
    }),
    name: z.string(),
    person: personRefSchema.optional().meta({ description: 'The person it is linked to' }),
    suggested_person: personRefSchema.optional().meta({
      description: 'The only person without a link who has the same name, ignoring case and accents',
    }),
    uid: contactUidSchema,
  })
  .meta({ description: 'A contact of the connected Nextcloud account', id: 'NextcloudContact' })

export type NextcloudContact = z.infer<typeof nextcloudContactSchema>

export const nextcloudAddressbookSchema = z
  .object({
    display_name: z.string().meta({ description: 'Its name in Nextcloud' }),
    error: z.string().optional().meta({
      description: 'Why it could not be read; none of its contacts are listed then',
    }),
    href: addressbookHrefSchema,
  })
  .meta({ description: 'An address book of the connected Nextcloud account', id: 'NextcloudAddressbook' })

export type NextcloudAddressbook = z.infer<typeof nextcloudAddressbookSchema>

export const nextcloudContactsResponseSchema = baseResponseSchema
  .extend({
    addressbooks: z.array(nextcloudAddressbookSchema),
    data: z.array(nextcloudContactSchema).meta({ description: 'The contacts, by name' }),
  })
  .meta({ description: 'The contacts of the Nextcloud account', id: 'NextcloudContactsResponse' })

export type NextcloudContactsResponse = z.infer<typeof nextcloudContactsResponseSchema>

export const linkNextcloudContactSchema = z
  .object({
    addressbook_href: addressbookHrefSchema.min(1).max(2000),
    person_id: z.string().uuid().optional().meta({
      description: 'The person to link it to; absent to add a new person with its name',
    }),
    uid: contactUidSchema.min(1).max(2000),
  })
  .meta({ description: 'A contact to link', id: 'LinkNextcloudContact' })

export type LinkNextcloudContact = z.infer<typeof linkNextcloudContactSchema>

export const linkNextcloudContactsBodySchema = z
  .object({
    contacts: z.array(linkNextcloudContactSchema).min(1).max(200),
    notify_days_before: notifyDaysSchema
      .nullable()
      .optional()
      .meta({
        description: `Days before each date to raise an \`important_date\` notification (0 = on the day, at most ${PERSON_NOTIFY_DAYS_MAX}), for the birthdays and dates this adds; null or absent for none. One that was there already keeps its own`,
      }),
  })
  .meta({ description: 'The Nextcloud contacts to link to people', id: 'LinkNextcloudContactsBody' })

export type LinkNextcloudContactsBody = z.infer<typeof linkNextcloudContactsBodySchema>

export const linkedNextcloudContactSchema = z
  .object({
    addressbook_href: addressbookHrefSchema,
    created: z.boolean().meta({ description: 'Whether the person was added for the contact' }),
    person: personRefSchema,
    uid: contactUidSchema,
  })
  .meta({ description: 'A contact that is now linked', id: 'LinkedNextcloudContact' })

export type LinkedNextcloudContact = z.infer<typeof linkedNextcloudContactSchema>

export const failedNextcloudContactSchema = z
  .object({
    addressbook_href: addressbookHrefSchema,
    error: z.string().meta({ description: 'Why it could not be linked' }),
    uid: contactUidSchema,
  })
  .meta({ description: 'A contact that could not be linked', id: 'FailedNextcloudContact' })

export type FailedNextcloudContact = z.infer<typeof failedNextcloudContactSchema>

export const linkNextcloudContactsResponseSchema = baseResponseSchema
  .extend({
    data: z.array(linkedNextcloudContactSchema).meta({ description: 'The contacts that were linked' }),
    failed: z.array(failedNextcloudContactSchema).meta({
      description: 'The contacts that could not be linked, which does not stop the others',
    }),
  })
  .meta({ description: 'The outcome of linking contacts', id: 'LinkNextcloudContactsResponse' })

export type LinkNextcloudContactsResponse = z.infer<typeof linkNextcloudContactsResponseSchema>

const withoutTrailingSlashes = (path: string): string => path.replace(/\/+$/, '') || '/'

const isFolderPath = (path: string): boolean =>
  path === '/' ||
  (path.startsWith('/') &&
    !/\p{Cc}/u.test(path) &&
    path
      .slice(1)
      .split('/')
      .every((segment) => segment !== '' && segment !== '.' && segment !== '..'))

export const nextcloudFolderPathSchema = z
  .string()
  .max(1000)
  .trim()
  .min(1)
  .overwrite(withoutTrailingSlashes)
  .refine(isFolderPath, 'Must be a path such as /Sport/Rides, starting with / and without . or .. in it')
  .meta({
    description: 'A folder of the user in Nextcloud, as a path below their files; `/` is all their files',
    example: '/Sport/Rides',
    id: 'NextcloudFolderPath',
  })

export const setNextcloudFilesFolderBodySchema = z
  .object({
    folder_path: nextcloudFolderPathSchema.nullable().meta({
      description: 'The folder to import activity files from, with its subfolders; null to import none',
    }),
  })
  .meta({ description: 'The Nextcloud folder to import from', id: 'SetNextcloudFilesFolderBody' })

export type SetNextcloudFilesFolderBody = z.infer<typeof setNextcloudFilesFolderBodySchema>

export const nextcloudFilesFolderResponseSchema = baseResponseSchema
  .extend({
    folder_path: z.string().nullable().meta({
      description: 'The folder activity files are imported from, with its subfolders; null when none is',
      example: '/Sport/Rides',
    }),
  })
  .meta({ description: 'The chosen Nextcloud folder', id: 'NextcloudFilesFolderResponse' })

export type NextcloudFilesFolderResponse = z.infer<typeof nextcloudFilesFolderResponseSchema>

export const nextcloudFoldersQuerySchema = z
  .object({ path: nextcloudFolderPathSchema.default('/') })
  .meta({ description: 'The folder to look in', id: 'NextcloudFoldersQuery' })

export type NextcloudFoldersQuery = z.infer<typeof nextcloudFoldersQuerySchema>

export const nextcloudListKinds = ['calendars', 'contacts', 'folders'] as const

export type NextcloudListKind = (typeof nextcloudListKinds)[number]

export const listNextcloudToolSchema = z
  .object({
    kind: z.enum(nextcloudListKinds).meta({ description: 'What to list' }),
    path: nextcloudFolderPathSchema.optional().meta({
      description:
        'Only for folders: the folder to look in, such as /Sport (default / for the top of the files)',
    }),
  })
  .meta({ description: 'Input for listing what is on Nextcloud over MCP', id: 'ListNextcloudToolInput' })

export const nextcloudFolderSchema = z
  .object({
    name: z.string(),
    path: z.string().meta({ description: 'Its path below the files of the user', example: '/Sport/Rides' }),
  })
  .meta({ description: 'A folder in Nextcloud', id: 'NextcloudFolder' })

export type NextcloudFolder = z.infer<typeof nextcloudFolderSchema>

export const nextcloudFoldersResponseSchema = baseResponseSchema
  .extend({
    folders: z.array(nextcloudFolderSchema).meta({ description: 'The folders directly in it, by name' }),
    path: z.string().meta({ description: 'The folder that was looked in' }),
  })
  .meta({ description: 'The folders in a Nextcloud folder', id: 'NextcloudFoldersResponse' })

export type NextcloudFoldersResponse = z.infer<typeof nextcloudFoldersResponseSchema>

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
