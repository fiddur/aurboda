import { z } from 'zod'

import { normalizeFediverseHandle, normalizeRedditUsername } from '../support-contacts.ts'
import { baseResponseSchema, dateOnlySchema, iso8601DateTimeSchema } from './common.ts'
import { hashtagInputSchema, officialFeedSettingSchema } from './feed.ts'
import { adminUserPlanShape } from './plans.ts'
import { emailInputSchema, invitationTokenSchema, signupProfileShape } from './profile.ts'

export const signupModeSchema = z.enum(['open', 'invite_only', 'closed']).meta({
  description: 'Server signup mode',
  example: 'open',
  id: 'SignupMode',
})

export type SignupMode = z.infer<typeof signupModeSchema>

export const androidAppSchema = z
  .object({
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .meta({ description: 'SHA-256 of the APK, lowercase hex' }),
    size_bytes: z.number().int().positive().meta({ description: 'Size of the APK in bytes' }),
    version_code: z.number().int().positive().meta({ description: "The APK's Android version code" }),
    version_name: z
      .string()
      .min(1)
      .meta({ description: 'The version shown to people, `1.0.<version_code>`' }),
  })
  .meta({
    description: 'The Android app a server carries, built from the same commit as the server',
    id: 'AndroidApp',
  })

export type AndroidApp = z.infer<typeof androidAppSchema>

export const serverStatusResponseSchema = baseResponseSchema
  .extend({
    android_app: androidAppSchema.nullable().optional().meta({
      description:
        'The Android app this server carries, at `GET /android/aurboda.apk`; null when it carries none',
    }),
    federation: z
      .boolean()
      .optional()
      .meta({ description: 'Whether this instance supports cross-instance federation' }),
    product: z
      .literal('aurboda')
      .optional()
      .meta({ description: 'Product identifier for federation discovery' }),
    public_tag_pages: z.array(z.string()).optional().meta({
      description:
        'Hashtags (lowercase, without `#`) that have a public page at `/tags/<tag>` listing posts from every server',
    }),
    official_feed: z
      .boolean()
      .optional()
      .meta({ description: 'Whether this instance has an official feed (its blog, at `/blog`)' }),
    oidc_dynamic_registration: z.boolean().optional().meta({
      description:
        'Whether `POST /auth/oidc/discover` is on: sign-in through a provider found from the email the user types',
    }),
    password_sign_in: z.boolean().optional().meta({
      description:
        'false: this server takes no password signup and no password change; a password still signs in an account with no other way in',
    }),
    signup_allowed: z
      .boolean()
      .meta({ description: 'Whether signup is allowed (deprecated, use signupMode)' }),
    billing_enabled: z
      .boolean()
      .optional()
      .meta({ description: 'Whether this server charges for accounts after a free trial' }),
    contact_fediverse: z.string().nullable().optional().meta({
      description:
        "The server admin's fediverse handle, `name@host` without a leading `@` (null when not set)",
    }),
    email_enabled: z.boolean().optional().meta({
      description:
        'Whether this server sends email: when true, a password reset or passkey recovery link can be requested by email',
    }),
    contact_reddit: z
      .string()
      .nullable()
      .optional()
      .meta({ description: "The server admin's Reddit username, without `u/` (null when not set)" }),
    price_text: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'The price after the trial, as the admin wrote it (when billing is enabled)' }),
    signup_mode: signupModeSchema.meta({ description: 'Current signup mode' }),
    trial_days: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Length of the free trial for new accounts, in days (when billing is enabled)' }),
    version: z.string().optional().meta({ description: 'Instance build/version identifier' }),
  })
  .meta({ id: 'ServerStatusResponse' })

export type ServerStatusResponse = z.infer<typeof serverStatusResponseSchema>

/** The password rule signup, login and a password reset share: any non-empty string. */
export const accountPasswordSchema = z.string().min(1)

export const signupBodySchema = z
  .object({
    ...signupProfileShape,
    invitation: invitationTokenSchema.optional(),
    password: accountPasswordSchema.meta({ description: 'User password' }),
    username: z.string().min(1).meta({ description: 'Username' }),
  })
  .meta({ id: 'SignupBody' })

export type SignupBody = z.infer<typeof signupBodySchema>

export const signupResponseSchema = baseResponseSchema
  .extend({
    is_admin: z.boolean().optional().meta({ description: 'Whether the user is an admin' }),
    token: z.string().optional().meta({ description: 'Authentication token' }),
  })
  .meta({ id: 'SignupResponse' })

export type SignupResponse = z.infer<typeof signupResponseSchema>

export const loginBodySchema = z
  .object({
    password: z.string().min(1).meta({ description: 'User password' }),
    username: z.string().min(1).meta({ description: 'Username' }),
  })
  .meta({ id: 'LoginBody' })

export type LoginBody = z.infer<typeof loginBodySchema>

export const loginResponseSchema = z
  .object({
    add_login_method: z.boolean().optional().meta({
      description:
        'true when the server is turning passwords off and this account has no other way in yet: send the user to add a passkey or link a provider',
    }),
    is_admin: z.boolean().optional().meta({ description: 'Whether the user is an admin' }),
    token: z.string().meta({ description: 'Authentication token' }),
  })
  .meta({ id: 'LoginResponse' })

export type LoginResponse = z.infer<typeof loginResponseSchema>

export const versionResponseSchema = baseResponseSchema
  .extend({
    build_sha: z.string().meta({ description: 'Build commit SHA or "dev"' }),
  })
  .meta({ id: 'VersionResponse' })

export type VersionResponse = z.infer<typeof versionResponseSchema>

export const authTokenResponseSchema = baseResponseSchema
  .extend({
    token: z.string().meta({ description: 'Fresh API token' }),
  })
  .meta({ id: 'AuthTokenResponse' })

export type AuthTokenResponse = z.infer<typeof authTokenResponseSchema>

export const sessionTokenResponseSchema = baseResponseSchema
  .extend({
    token: z.string().meta({
      description:
        'A renewable session token: valid for 30 days from now unless renewed again. The client replaces the one it holds with this one.',
    }),
  })
  .meta({ id: 'SessionTokenResponse' })

export type SessionTokenResponse = z.infer<typeof sessionTokenResponseSchema>

export const sessionInfoResponseSchema = baseResponseSchema
  .extend({
    is_admin: z.boolean().meta({ description: 'Whether the account is an admin of this server' }),
    username: z.string().meta({ description: 'The account the bearer token signs in to' }),
  })
  .meta({ description: 'Whose token this is', id: 'SessionInfoResponse' })

export type SessionInfoResponse = z.infer<typeof sessionInfoResponseSchema>

export const publicTagFollowSchema = z
  .object({
    state: z.enum(['pending', 'accepted', 'unresolved']).meta({
      description:
        "`accepted`: the tag actor accepted the instance actor's follow and its posts are kept; `pending`: sent, not yet accepted (sent again on the next save); `unresolved`: the tag actor could not be found (tried again on the next save)",
    }),
    tag: z.string().meta({ description: 'The hashtag, lowercase without `#`' }),
  })
  .meta({
    description: "A public tag page's follow of its tag actor on the tag actor host",
    id: 'PublicTagFollow',
  })

export type PublicTagFollow = z.infer<typeof publicTagFollowSchema>

export const smtpSecuritySchema = z.enum(['starttls', 'tls', 'none']).meta({
  description:
    'How the SMTP connection is secured: `starttls` upgrades a plain connection (usually port 587, the default), `tls` is TLS from the start (usually port 465), `none` is unencrypted (only for a relay on the same host or network)',
  id: 'SmtpSecurity',
})

export type SmtpSecurity = z.infer<typeof smtpSecuritySchema>

export const DEFAULT_SMTP_PORT = 587

export const adminSettingsResponseSchema = baseResponseSchema
  .extend({
    admin_count: z.number().int().meta({ description: 'Number of admin users' }),
    audit_log_retention_days: z
      .number()
      .int()
      .meta({ description: 'Number of days to keep audit log entries (default: 3)' }),
    billing_enabled: z.boolean().meta({
      description:
        'Whether accounts are billed: new accounts get a free trial, then become read-only unless paid',
    }),
    contact_fediverse: z.string().meta({
      description:
        'Fediverse handle users can reach the admin at, `name@host` without a leading `@` (empty when not set)',
    }),
    contact_reddit: z.string().meta({
      description: 'Reddit username users can message the admin at, without `u/` (empty when not set)',
    }),
    grace_days: z
      .number()
      .int()
      .meta({ description: 'Days after a trial or paid period ends before the account becomes read-only' }),
    garmin_personal_key_enabled: z.boolean().meta({
      description:
        'Whether users may connect Garmin with a Personal API key (keys already stored keep syncing when off)',
    }),
    garmin_client_id_set: z.boolean().meta({
      description: 'Whether a Garmin Connect Developer Program OAuth client ID is configured',
    }),
    garmin_client_secret_set: z.boolean().meta({
      description: 'Whether a Garmin Connect Developer Program OAuth client secret is configured',
    }),
    garmin_redirect_uri: z.string().meta({
      description: 'Absolute OAuth redirect URI to register with Garmin (derived from API_BASE_URL)',
    }),
    garmin_push_url: z.string().meta({
      description:
        'Absolute URL to register at Garmin as the push endpoint of every summary type. It holds a secret: keep it private',
    }),
    dropbox_app_key_set: z.boolean().meta({ description: 'Whether a Dropbox app key is configured' }),
    dropbox_app_secret_set: z.boolean().meta({ description: 'Whether a Dropbox app secret is configured' }),
    dropbox_redirect_uri: z.string().meta({
      description: 'Absolute OAuth redirect URI to register with the Dropbox app (derived from API_BASE_URL)',
    }),
    wahoo_client_id_set: z.boolean().meta({ description: 'Whether a Wahoo client ID is configured' }),
    wahoo_client_secret_set: z.boolean().meta({ description: 'Whether a Wahoo client secret is configured' }),
    wahoo_redirect_uri: z.string().meta({
      description: 'Absolute OAuth redirect URI to register with the Wahoo app (derived from API_BASE_URL)',
    }),
    wahoo_webhook_token_set: z.boolean().meta({
      description: 'Whether a Wahoo webhook token is configured; without one, webhook events are refused',
    }),
    wahoo_webhook_url: z.string().meta({
      description:
        'Absolute URL to register as the webhook URL of the Wahoo app (derived from API_BASE_URL); Wahoo must reach it over HTTPS',
    }),
    gravl_client_id_set: z.boolean().meta({ description: 'Whether a Gravl OAuth client ID is configured' }),
    gravl_client_secret_set: z
      .boolean()
      .meta({ description: 'Whether a Gravl OAuth client secret is configured' }),
    gravl_redirect_uri: z.string().meta({
      description: 'Absolute OAuth redirect URI to register with Gravl (derived from API_BASE_URL)',
    }),
    invitations_cancelled_at: iso8601DateTimeSchema.nullable().meta({
      description:
        'When the outstanding invitations were last cancelled; null if never. Invitations created at or before it no longer work.',
    }),
    lastfm_api_key_set: z.boolean().meta({ description: 'Whether a Last.fm API key is configured' }),
    oura_client_id_set: z.boolean().meta({ description: 'Whether an Oura client ID is configured' }),
    oura_client_secret_set: z.boolean().meta({ description: 'Whether an Oura client secret is configured' }),
    oura_webhook_available: z.boolean().meta({
      description: 'Whether Oura webhook push can be enabled (requires HTTPS and Oura credentials)',
    }),
    oura_webhook_enabled: z.boolean().meta({ description: 'Whether Oura webhook push sync is enabled' }),
    official_feed: officialFeedSettingSchema,
    payment_url: z
      .string()
      .meta({ description: 'Where users pay, e.g. a Patreon page (empty when not set)' }),
    price_text: z
      .string()
      .meta({ description: 'The price shown to users, e.g. "3 € / month" (empty when not set)' }),
    public_tag_pages: z.array(z.string()).meta({
      description:
        "Hashtags (lowercase, without `#`) with a public page at `/tags/<tag>`: the server follows each tag's actor on the tag actor host and lists the public posts it announces",
    }),
    public_tag_follows: z.array(publicTagFollowSchema).meta({
      description: "Each configured public tag page's follow of its tag actor, in `public_tag_pages` order",
    }),
    public_tag_retention_days: z
      .number()
      .int()
      .meta({ description: 'Days a post stays on the public tag pages (default 30)' }),
    sentry_dsn: z
      .string()
      .nullable()
      .meta({ description: 'Sentry DSN for backend error reporting (null if not configured)' }),
    signup_mode: signupModeSchema.meta({ description: 'Current signup mode' }),
    strava_client_id_set: z.boolean().meta({ description: 'Whether a Strava client ID is configured' }),
    strava_client_secret_set: z
      .boolean()
      .meta({ description: 'Whether a Strava client secret is configured' }),
    tag_actor_host: z.string().meta({
      description:
        'Host of the hashtag actors users follow to follow a tag: following `#running` follows `running@<host>` (default `tags.pub`)',
    }),
    smtp_from: z.string().meta({
      description: "Sender of the server's mail, e.g. `Aurboda <no-reply@example.org>` (empty when not set)",
    }),
    smtp_host: z
      .string()
      .meta({ description: 'SMTP server host name (empty when not set: no mail is sent)' }),
    smtp_password_set: z.boolean().meta({ description: 'Whether an SMTP password is configured' }),
    smtp_port: z.number().int().meta({ description: 'SMTP server port (default 587)' }),
    smtp_security: smtpSecuritySchema,
    smtp_user: z.string().meta({ description: 'SMTP user name (empty when the server needs no login)' }),
    email_enabled: z.boolean().meta({
      description:
        'Whether the server sends email: true when the SMTP host and the From address are set. Used for verifying account addresses, password reset and passkey recovery links.',
    }),
    trial_days: z.number().int().meta({ description: 'Length of the free trial for new accounts, in days' }),
    withings_client_id_set: z
      .boolean()
      .meta({ description: 'Whether a Withings OAuth client ID is configured' }),
    withings_client_secret_set: z
      .boolean()
      .meta({ description: 'Whether a Withings OAuth client secret is configured' }),
    withings_redirect_uri: z.string().meta({
      description: 'Absolute OAuth callback URI to register with Withings (derived from API_BASE_URL)',
    }),
    withings_notify_url: z.string().meta({
      description:
        'Absolute URL Withings sends its data notifications to (derived from API_BASE_URL); Withings must reach it over HTTPS',
    }),
  })
  .meta({ id: 'AdminSettingsResponse' })

export type AdminSettingsResponse = z.infer<typeof adminSettingsResponseSchema>

/** At most this many hashtags have a public page. */
export const publicTagPagesMax = 20

/** Days a post stays on the public tag pages unless the admin sets otherwise. */
export const defaultPublicTagRetentionDays = 30

/** The webhook is authenticated by this token alone. */
const WAHOO_WEBHOOK_TOKEN_MIN_LENGTH = 24

const normalizedOr =
  (normalize: (value: string) => string | null, message: string) =>
  (value: string, ctx: z.RefinementCtx): string => {
    const normalized = normalize(value)
    if (normalized != null) return normalized
    ctx.addIssue({ code: 'custom', message })
    return z.NEVER
  }

export const updateAdminSettingsBodySchema = z
  .object({
    audit_log_retention_days: z
      .number()
      .int()
      .positive()
      .max(365)
      .optional()
      .meta({ description: 'Number of days to keep audit log entries (1-365, default: 3)' }),
    billing_enabled: z.boolean().optional().meta({
      description:
        'Enable or disable billing. Enabling it marks every account that exists then as exempt; disabling lifts every restriction.',
    }),
    blog_username: z.string().min(1).nullable().optional().meta({
      description:
        'Deprecated, use `official_feed`: sets the official feed to this one user with no tag filter (null turns it off). Ignored when `official_feed` is given.',
    }),
    contact_fediverse: z
      .string()
      .max(255)
      .transform(normalizedOr(normalizeFediverseHandle, 'A fediverse handle, e.g. @name@example.social'))
      .optional()
      .meta({
        description:
          'Fediverse handle users can reach the admin at, `@name@host` or `name@host` (stored without the leading `@`); empty to clear',
      }),
    contact_reddit: z
      .string()
      .max(255)
      .transform(normalizedOr(normalizeRedditUsername, 'A Reddit username, e.g. u/name'))
      .optional()
      .meta({
        description:
          'Reddit username users can message the admin at: `name`, `u/name` or a reddit.com profile URL (stored as the bare name); empty to clear',
      }),
    grace_days: z
      .number()
      .int()
      .min(0)
      .max(365)
      .optional()
      .meta({ description: 'Days after expiry before an account becomes read-only (0-365, default 14)' }),
    garmin_personal_key_enabled: z.boolean().optional().meta({
      description:
        'Allow or stop new Garmin Personal API key connections (default on); keys already stored keep syncing',
    }),
    garmin_client_id: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Garmin Connect Developer Program OAuth client ID (set to null to clear)' }),
    garmin_client_secret: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Garmin Connect Developer Program OAuth client secret (set to null to clear)' }),
    dropbox_app_key: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Dropbox app key (set to null to clear)' }),
    dropbox_app_secret: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Dropbox app secret (set to null to clear)' }),
    wahoo_client_id: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Wahoo client ID (set to null to clear)' }),
    wahoo_client_secret: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Wahoo client secret (set to null to clear)' }),
    wahoo_webhook_token: z
      .string()
      .refine((token) => token === '' || token.length >= WAHOO_WEBHOOK_TOKEN_MIN_LENGTH, {
        message: `The Wahoo webhook token must have at least ${WAHOO_WEBHOOK_TOKEN_MIN_LENGTH} characters`,
      })
      .nullable()
      .optional()
      .meta({
        description: `The webhook token entered in the Wahoo app settings, which Wahoo sends with every event: at least ${WAHOO_WEBHOOK_TOKEN_MIN_LENGTH} characters, e.g. from \`openssl rand -hex 24\` (set to null or an empty string to clear)`,
      }),
    gravl_client_id: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Gravl OAuth client ID, gci_… (set to null to clear)' }),
    gravl_client_secret: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Gravl OAuth client secret, gcs_… (set to null to clear)' }),
    lastfm_api_key: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Last.fm API key (set to null to clear)' }),
    oura_client_id: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Oura API client ID (set to null to clear)' }),
    oura_client_secret: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Oura API client secret (set to null to clear)' }),
    oura_webhook_enabled: z
      .boolean()
      .optional()
      .meta({ description: 'Enable or disable Oura webhook push sync' }),
    official_feed: officialFeedSettingSchema.optional().meta({
      description: 'Replace the official feed setting; empty `users` and `remote_authors` turn it off',
    }),
    payment_url: z
      .union([z.literal(''), z.url({ protocol: /^https$/ })])
      .optional()
      .meta({ description: 'Where users pay, an https URL (e.g. a Patreon page); empty to clear' }),
    price_text: z
      .string()
      .max(200)
      .optional()
      .meta({ description: 'The price shown to users, e.g. "3 € / month"; empty to clear' }),
    public_tag_pages: z.array(hashtagInputSchema).max(publicTagPagesMax).optional().meta({
      description:
        'Replace the hashtags with a public page at `/tags/<tag>` (at most 20). The server follows `<tag>@<tag actor host>` for each added tag and unfollows each removed one; empty turns the pages off',
    }),
    public_tag_retention_days: z
      .number()
      .int()
      .min(1)
      .max(365)
      .optional()
      .meta({ description: 'Days a post stays on the public tag pages (1-365, default 30)' }),
    sentry_dsn: z.string().url().nullable().optional().meta({
      description:
        'Sentry DSN for backend error reporting (set to null to clear). Takes effect after the next backend restart.',
    }),
    signup_mode: signupModeSchema.optional().meta({ description: 'New signup mode' }),
    strava_client_id: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Strava API client ID (set to null to clear)' }),
    strava_client_secret: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Strava API client secret (set to null to clear)' }),
    withings_client_id: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Withings OAuth client ID (set to null to clear)' }),
    withings_client_secret: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Withings OAuth client secret (set to null to clear)' }),
    tag_actor_host: z
      .string()
      .max(253)
      .transform((value) => value.trim().toLowerCase())
      .refine((value) => value === '' || /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(value), {
        message: 'A bare hostname, e.g. tags.pub',
      })
      .optional()
      .meta({
        description:
          'Host of the hashtag actors (a bare hostname, e.g. `tags.pub`); empty resets to the default `tags.pub`',
      }),
    smtp_from: z
      .string()
      .trim()
      .max(320)
      .refine(
        (value) =>
          value === '' ||
          (!/[,;]/.test(value) && /^(?:[^@\s<>]+@[^@\s<>]+|[^<>]*<[^@\s<>]+@[^@\s<>]+>)$/.test(value)),
        {
          message:
            'A single sender address without commas or semicolons, e.g. no-reply@example.org or Aurboda <no-reply@example.org>',
        },
      )
      .nullable()
      .optional()
      .meta({
        description:
          "Sender of the server's mail: an address, or `Name <address>` (null or empty to clear, which turns email off)",
      }),
    smtp_host: z
      .string()
      .trim()
      .max(253)
      .nullable()
      .optional()
      .meta({ description: 'SMTP server host name (null or empty to clear, which turns email off)' }),
    smtp_password: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'SMTP password (set to null to clear). Never returned.' }),
    smtp_port: z
      .number()
      .int()
      .min(1)
      .max(65535)
      .optional()
      .meta({ description: 'SMTP server port (default 587)' }),
    smtp_security: smtpSecuritySchema.optional(),
    smtp_user: z
      .string()
      .trim()
      .max(320)
      .nullable()
      .optional()
      .meta({ description: 'SMTP user name (null or empty when the server needs no login)' }),
    trial_days: z
      .number()
      .int()
      .min(0)
      .max(3650)
      .optional()
      .meta({ description: 'Length of the free trial for new accounts, in days (0-3650, default 90)' }),
  })
  .meta({ id: 'UpdateAdminSettingsBody' })

export const adminTestEmailBodySchema = z
  .object({
    to: emailInputSchema.optional().meta({
      description: "Where to send the test mail; default the admin's own account email",
      example: 'me@example.com',
    }),
  })
  .meta({ id: 'AdminTestEmailBody' })

export type AdminTestEmailBody = z.infer<typeof adminTestEmailBodySchema>

export const adminTestEmailResponseSchema = baseResponseSchema
  .extend({ to: z.string().optional().meta({ description: 'The address the test mail went to' }) })
  .meta({
    description:
      'The outcome of a test mail: on failure, `error` carries the SMTP error to fix the settings by',
    id: 'AdminTestEmailResponse',
  })

export type AdminTestEmailResponse = z.infer<typeof adminTestEmailResponseSchema>

export type UpdateAdminSettingsBody = z.infer<typeof updateAdminSettingsBodySchema>

export const MAX_INVITATION_EXPIRY_HOURS = 720

export const createInvitationBodySchema = z
  .object({
    expiry_hours: z
      .number()
      .int()
      .positive()
      .max(MAX_INVITATION_EXPIRY_HOURS, { message: 'An invitation lasts at most 30 days (720 hours)' })
      .optional()
      .meta({
        description: 'Hours until invitation expires (default: 168 = 7 days, at most 720 = 30 days)',
        example: 168,
      }),
  })
  .meta({ id: 'CreateInvitationBody' })

export type CreateInvitationBody = z.infer<typeof createInvitationBodySchema>

export const invitationResponseSchema = baseResponseSchema
  .extend({
    expires_at: iso8601DateTimeSchema.meta({ description: 'Expiration timestamp' }),
    token: z.string().meta({ description: 'Invitation token' }),
    url: z.string().meta({ description: 'Full invitation URL' }),
  })
  .meta({ id: 'InvitationResponse' })

export type InvitationResponse = z.infer<typeof invitationResponseSchema>

export const cancelInvitationsResponseSchema = baseResponseSchema
  .extend({
    cancelled_at: iso8601DateTimeSchema.meta({
      description: 'Invitations created at or before this moment no longer work',
    }),
  })
  .meta({ id: 'CancelInvitationsResponse' })

export type CancelInvitationsResponse = z.infer<typeof cancelInvitationsResponseSchema>

const adminUserAccountShape = {
  ...adminUserPlanShape,
  created_at: iso8601DateTimeSchema
    .nullable()
    .meta({ description: 'Signup time; null for an account that existed before signup dates were tracked' }),
  email: z
    .string()
    .nullable()
    .meta({ description: "The user's private email address; null when none is set. Admins only read it." }),
  is_admin: z.boolean().meta({ description: 'Whether the user is an admin' }),
  pre_existing: z
    .boolean()
    .meta({ description: 'Whether the account existed before signup dates were tracked' }),
  storage_bytes: z
    .number()
    .int()
    .nullable()
    .meta({ description: "Size of the user's database in bytes (null when unknown)" }),
  username: z.string().meta({ description: 'Username' }),
}

export const adminUserIngestSchema = z
  .object({
    items_30d: z
      .number()
      .int()
      .meta({ description: 'Records or points stored over the last 30 days (today included)' }),
    last_at: iso8601DateTimeSchema
      .nullable()
      .meta({ description: 'Time of the last ingest within the usage retention (400 days)' }),
    per_day_30d: z.number().meta({ description: 'Ingest events per day over the last 30 days' }),
    per_day_7d: z.number().meta({ description: 'Ingest events per day over the last 7 days' }),
    sources: z.array(z.string()).meta({
      description: 'Data sources that ingested in the last 30 days (garmin, oura, health_connect, ...)',
    }),
  })
  .meta({ description: 'How often data comes in for a user', id: 'AdminUserIngest' })

export type AdminUserIngest = z.infer<typeof adminUserIngestSchema>

export const adminUserChannelUseSchema = z
  .object({
    active_days_30d: z
      .number()
      .int()
      .meta({ description: 'Days with a read or write on this channel over the last 30 days' }),
    last_at: iso8601DateTimeSchema
      .nullable()
      .meta({ description: 'Time of the last read or write within the usage retention (400 days)' }),
    reads_30d: z.number().int().meta({ description: 'Reads over the last 30 days' }),
    writes_30d: z.number().int().meta({ description: 'Writes over the last 30 days' }),
  })
  .meta({ description: "A user's use of one channel", id: 'AdminUserChannelUse' })

export type AdminUserChannelUse = z.infer<typeof adminUserChannelUseSchema>

export const adminUsageChannels = ['web', 'android', 'mcp', 'api'] as const

export const adminUsageChannelSchema = z
  .enum(adminUsageChannels)
  .meta({ description: 'Channel a user reads or writes through', id: 'AdminUsageChannel' })

export type AdminUsageChannel = z.infer<typeof adminUsageChannelSchema>

export const adminUserOverviewSchema = z
  .object({
    ...adminUserAccountShape,
    ingest: adminUserIngestSchema,
    last_api_at: iso8601DateTimeSchema
      .nullable()
      .meta({ description: 'Latest last use of the mcp or api channel' }),
    last_ui_at: iso8601DateTimeSchema.nullable().meta({ description: 'Last use of the web app' }),
    retired_tools_30d: z
      .array(z.string())
      .meta({ description: 'Old MCP tool names called in the last 30 days, sorted' }),
    use: z
      .object({
        android: adminUserChannelUseSchema,
        api: adminUserChannelUseSchema,
        mcp: adminUserChannelUseSchema,
        web: adminUserChannelUseSchema,
      })
      .meta({ description: 'Use per channel' }),
  })
  .meta({ description: 'One user on the installation, with storage and usage', id: 'AdminUserOverview' })

export type AdminUserOverview = z.infer<typeof adminUserOverviewSchema>

export const adminUsersResponseSchema = baseResponseSchema
  .extend({
    users: z.array(adminUserOverviewSchema).meta({ description: 'Every user, by username' }),
  })
  .meta({ id: 'AdminUsersResponse' })

export type AdminUsersResponse = z.infer<typeof adminUsersResponseSchema>

export const adminUserUsageQuerySchema = z
  .object({
    days: z.coerce
      .number()
      .int()
      .min(1)
      .max(400)
      .default(90)
      .meta({ description: 'Days of daily usage to return, today included (1-400, default 90)' }),
  })
  .meta({ id: 'AdminUserUsageQuery' })

export type AdminUserUsageQuery = z.infer<typeof adminUserUsageQuerySchema>

export const adminUserUsageDaySchema = z
  .object({
    channel: z.string().meta({
      description:
        'web, android, mcp or api for read/write; the data source for ingest; the old MCP tool name for retired',
    }),
    count: z.number().int().meta({ description: 'Events that day' }),
    day: dateOnlySchema.meta({ description: 'UTC day' }),
    items: z.number().int().meta({ description: 'Items that day (records or points stored, for ingest)' }),
    kind: z.enum(['read', 'write', 'ingest', 'retired']).meta({
      description:
        'Kind of usage; retired is a call by an old MCP tool name, also counted as a read or write unless the scopes of its token refused it',
    }),
  })
  .meta({ description: 'Usage of one kind and channel on one day', id: 'AdminUserUsageDay' })

export type AdminUserUsageDay = z.infer<typeof adminUserUsageDaySchema>

export const adminUserTableSizeSchema = z
  .object({
    bytes: z.number().int().meta({ description: 'Total size including indexes and TOAST' }),
    table: z.string().meta({ description: 'Table name' }),
  })
  .meta({ description: 'Size of one table in a user database', id: 'AdminUserTableSize' })

export type AdminUserTableSize = z.infer<typeof adminUserTableSizeSchema>

export const adminUserUsageSchema = z
  .object({
    ...adminUserAccountShape,
    daily: z.array(adminUserUsageDaySchema).meta({ description: 'Daily usage, oldest first' }),
    largest_tables: z
      .array(adminUserTableSizeSchema)
      .meta({ description: "The user database's ten largest tables, largest first" }),
    since: dateOnlySchema.meta({ description: 'First UTC day covered by daily' }),
  })
  .meta({ description: "One user's daily usage and storage", id: 'AdminUserUsage' })

export type AdminUserUsage = z.infer<typeof adminUserUsageSchema>

export const adminUserUsageResponseSchema = baseResponseSchema
  .extend({
    user: adminUserUsageSchema.optional().meta({ description: 'The user; absent when not found' }),
  })
  .meta({ id: 'AdminUserUsageResponse' })

export type AdminUserUsageResponse = z.infer<typeof adminUserUsageResponseSchema>

export const deleteAccountBodySchema = z
  .object({
    confirm_username: z
      .string()
      .min(1)
      .meta({ description: 'The username of the account being deleted, typed again to confirm' }),
  })
  .meta({
    description:
      'Confirmation for deleting an account. Deletion is permanent: every piece of data is removed and the username can never be used again.',
    id: 'DeleteAccountBody',
  })

export type DeleteAccountBody = z.infer<typeof deleteAccountBodySchema>

export const relayStyles = ['mastodon', 'litepub'] as const

export const relayStyleSchema = z.enum(relayStyles).meta({
  description:
    'How the relay is subscribed: mastodon (the URL is the relay inbox; a Follow of the Public collection) or litepub (the URL is the relay actor; a Follow of that actor, which follows back)',
  id: 'RelayStyle',
})

export type RelayStyle = z.infer<typeof relayStyleSchema>

export const relayStates = ['pending', 'accepted', 'rejected'] as const

export const relayStateSchema = z.enum(relayStates).meta({
  description: 'pending until the relay answers the Follow; only accepted relays receive posts',
  id: 'RelayState',
})

export type RelayState = z.infer<typeof relayStateSchema>

export const relaySchema = z
  .object({
    actor_uri: z
      .string()
      .nullable()
      .meta({ description: "The relay's actor id; null for a mastodon relay until its Accept names it" }),
    created_at: iso8601DateTimeSchema.meta({ description: 'When the relay was added' }),
    id: z.string().uuid().meta({ description: 'Relay subscription id' }),
    inbox_uri: z.string().meta({ description: 'The inbox public posts are delivered to' }),
    last_error: z
      .string()
      .nullable()
      .meta({ description: 'Why the last Follow could not be delivered; null when it was' }),
    state: relayStateSchema,
    style: relayStyleSchema,
    updated_at: iso8601DateTimeSchema.meta({ description: 'Last state change' }),
    url: z
      .string()
      .meta({ description: 'The URL the admin entered (inbox for mastodon, actor for litepub)' }),
  })
  .meta({
    description: 'A fediverse relay this server pushes the public posts of every local user to',
    id: 'Relay',
  })

export type Relay = z.infer<typeof relaySchema>

export const addRelayBodySchema = z
  .object({
    style: relayStyleSchema.default('mastodon'),
    url: z.string().url().meta({
      description: 'https URL: the relay inbox (mastodon) or the relay actor (litepub)',
      example: 'https://tags.pub/user/_____relay_____/inbox',
    }),
  })
  .meta({ id: 'AddRelayBody' })

export type AddRelayBody = z.infer<typeof addRelayBodySchema>

export const relaysResponseSchema = baseResponseSchema
  .extend({
    relays: z.array(relaySchema).optional().meta({ description: 'Every relay, oldest first' }),
  })
  .meta({ id: 'RelaysResponse' })

export type RelaysResponse = z.infer<typeof relaysResponseSchema>

export const relayResponseSchema = baseResponseSchema
  .extend({
    relay: relaySchema.optional().meta({ description: 'The relay; absent on error' }),
  })
  .meta({ id: 'RelayResponse' })

export type RelayResponse = z.infer<typeof relayResponseSchema>

export const resendPostUpdatesResponseSchema = baseResponseSchema
  .extend({
    posts: z.number().int().optional().meta({
      description: 'Public and unlisted posts whose Update is being queued for re-sending; absent on error',
    }),
  })
  .meta({ id: 'ResendPostUpdatesResponse' })

export type ResendPostUpdatesResponse = z.infer<typeof resendPostUpdatesResponseSchema>

export const federationDeliveryFailureSchema = z
  .object({
    failures: z
      .number()
      .int()
      .meta({ description: 'Failed delivery attempts since the server last accepted one' }),
    first_failed_at: iso8601DateTimeSchema.meta({ description: 'The first failure of the current run' }),
    inbox_host: z.string().meta({ description: 'Host of the inbox that could not be reached' }),
    last_error: z.string().meta({
      description: 'Status line of the latest failure (status code and reason, or the network error)',
    }),
    last_failed_at: iso8601DateTimeSchema.meta({ description: 'When the latest attempt failed' }),
    last_inbox: z.string().meta({ description: 'The inbox URL of the latest failed attempt' }),
    last_status: z
      .number()
      .int()
      .nullable()
      .meta({ description: 'HTTP status of the latest failure; null when no answer came' }),
    last_succeeded_at: iso8601DateTimeSchema.nullable().meta({
      description: 'When the server last accepted a delivery; null when never since recording began',
    }),
  })
  .meta({
    description: 'A remote server whose inbox could not be reached by the outbound delivery queue',
    id: 'FederationDeliveryFailure',
  })

export type FederationDeliveryFailure = z.infer<typeof federationDeliveryFailureSchema>

export const federationDeliveryFailuresResponseSchema = baseResponseSchema
  .extend({
    failures: z
      .array(federationDeliveryFailureSchema)
      .optional()
      .meta({ description: 'Servers whose latest deliveries failed, most recent failure first' }),
  })
  .meta({ id: 'FederationDeliveryFailuresResponse' })

export type FederationDeliveryFailuresResponse = z.infer<typeof federationDeliveryFailuresResponseSchema>
