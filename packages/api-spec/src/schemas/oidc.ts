/**
 * Single sign-on through OpenID Connect: the providers an admin configures, the login, link and
 * signup flows, and a user's links. See docs/sso.md.
 */

import { z } from 'zod'

import { baseResponseSchema, iso8601DateTimeSchema, queryBooleanSchema } from './common.ts'
import {
  displayNameInputSchema,
  EMAIL_MAX_LENGTH,
  emailFormatSchema,
  invitationTokenSchema,
} from './profile.ts'

export const OIDC_PROVIDER_ID_RE = /^[a-z][a-z0-9_-]{1,30}$/

export const oidcProviderIdSchema = z.string().regex(OIDC_PROVIDER_ID_RE).meta({
  description:
    'The provider id, chosen by the admin and used in URLs: 2-31 characters, a lowercase letter first, then lowercase letters, digits, - and _',
  example: 'google',
})

export const oidcPresets = ['google'] as const

export const oidcPresetSchema = z.enum(oidcPresets).meta({
  description: 'A known provider whose sign-in button follows its own branding (google)',
  id: 'OidcPreset',
})

export type OidcPreset = z.infer<typeof oidcPresetSchema>

/** Why an OIDC sign-in ended back on the login (or settings) page instead of signed in. */
export const oidcErrorCodes = [
  'failed',
  'expired',
  'domain_not_allowed',
  'not_linked',
  'signup_closed',
  'already_linked',
  'email_in_use',
] as const

export const oidcErrorCodeSchema = z.enum(oidcErrorCodes).meta({
  description:
    'failed: the provider refused or the answer did not validate; expired: the sign-in took too long or its link was used; domain_not_allowed: the email is not verified or not in an allowed domain; not_linked: no account is linked to this identity; signup_closed: no account may be created here; already_linked: the identity is linked to another account; email_in_use: the provider vouches for an email that an account here has verified already, so no second account is made for it (log in to that account and link the provider in Settings)',
  id: 'OidcErrorCode',
})

export type OidcErrorCode = z.infer<typeof oidcErrorCodeSchema>

const emailDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, 'Not a valid domain')

export const oidcProviderSchema = z
  .object({
    allow_signup: z
      .boolean()
      .meta({ description: 'Whether someone without an account may create one through this provider' }),
    allowed_email_domains: z.array(z.string()).meta({
      description:
        'When not empty, only a verified email in one of these domains may log in, link or sign up',
    }),
    client_id: z.string().meta({ description: 'The OAuth client id registered with the provider' }),
    client_secret_set: z.boolean().meta({ description: 'Whether a client secret is stored' }),
    created_at: iso8601DateTimeSchema,
    display_name: z.string().meta({ description: 'Shown on the buttons, e.g. "Google"' }),
    dynamic: z.boolean().meta({
      description:
        'Registered by Aurboda itself from an email a user typed (dynamic client registration); only `enabled` and `show_on_login` can change',
    }),
    enabled: z.boolean().meta({ description: 'Whether the provider is offered at all' }),
    id: oidcProviderIdSchema,
    issuer: z.string().meta({ description: 'The OpenID Connect issuer URL' }),
    preset: oidcPresetSchema.nullable(),
    redirect_uri: z.string().meta({
      description: 'The one redirect URI to register with the provider, the same for every provider',
    }),
    show_on_login: z.boolean().meta({
      description:
        'For a provider found from an email: whether the admin adopted it, so that it is a button on the login page for everyone, takes signups and links while the switch for found providers is off, and is never pruned. A configured provider is always shown, and this is false for it',
    }),
    updated_at: iso8601DateTimeSchema,
  })
  .meta({ description: 'An OpenID Connect provider as the admin sees it', id: 'OidcProvider' })

export type OidcProvider = z.infer<typeof oidcProviderSchema>

export const oidcProvidersResponseSchema = baseResponseSchema
  .extend({
    providers: z.array(oidcProviderSchema),
    redirect_uri: z.string().meta({ description: 'The redirect URI to register with every provider' }),
  })
  .meta({ id: 'OidcProvidersResponse' })

export type OidcProvidersResponse = z.infer<typeof oidcProvidersResponseSchema>

export const oidcProviderResponseSchema = baseResponseSchema
  .extend({ provider: oidcProviderSchema })
  .meta({ id: 'OidcProviderResponse' })

export type OidcProviderResponse = z.infer<typeof oidcProviderResponseSchema>

const providerFields = {
  allow_signup: z.boolean().meta({
    description: 'Whether someone without an account may create one through this provider (default false)',
  }),
  allowed_email_domains: z.array(emailDomainSchema).max(50).meta({
    description:
      'Only a verified email in one of these domains may log in, link or sign up; empty allows any (default)',
  }),
  client_id: z.string().trim().min(1).max(512).meta({ description: 'The OAuth client id' }),
  client_secret: z.string().min(1).max(1024).meta({
    description: 'The OAuth client secret. Write-only: never returned, only `client_secret_set`',
  }),
  display_name: z.string().trim().min(1).max(60).meta({ description: 'Shown on the buttons' }),
  enabled: z.boolean().meta({ description: 'Whether the provider is offered (default true)' }),
  issuer: z.string().trim().url().max(512).meta({
    description: 'The issuer URL, e.g. https://accounts.google.com. Must be https',
  }),
  preset: oidcPresetSchema.nullable(),
}

export const addOidcProviderBodySchema = z
  .object({
    ...providerFields,
    allow_signup: providerFields.allow_signup.optional(),
    allowed_email_domains: providerFields.allowed_email_domains.optional(),
    enabled: providerFields.enabled.optional(),
    id: oidcProviderIdSchema,
    preset: providerFields.preset.optional(),
  })
  .meta({
    description:
      'A new provider. The issuer is checked by fetching its discovery document before the provider is stored.',
    id: 'AddOidcProviderBody',
  })

export type AddOidcProviderBody = z.infer<typeof addOidcProviderBodySchema>

export const updateOidcProviderBodySchema = z
  .object({
    allow_signup: providerFields.allow_signup.optional(),
    allowed_email_domains: providerFields.allowed_email_domains.optional(),
    client_id: providerFields.client_id.optional(),
    client_secret: providerFields.client_secret.optional(),
    display_name: providerFields.display_name.optional(),
    enabled: providerFields.enabled.optional(),
    issuer: providerFields.issuer.optional(),
    preset: providerFields.preset.optional(),
    show_on_login: z.boolean().optional().meta({
      description:
        'Only for a provider found from an email: show it as a button on the login page for everyone',
    }),
  })
  .meta({
    description: 'The fields to change; an omitted field, the client secret included, keeps its value.',
    id: 'UpdateOidcProviderBody',
  })

export type UpdateOidcProviderBody = z.infer<typeof updateOidcProviderBodySchema>

export const deleteOidcProviderQuerySchema = z
  .object({
    force: queryBooleanSchema.optional().meta({
      description: 'Delete even when a linked user would be left with no way to log in',
    }),
  })
  .meta({ id: 'DeleteOidcProviderQuery' })

export type DeleteOidcProviderQuery = z.infer<typeof deleteOidcProviderQuerySchema>

export const deleteOidcProviderResponseSchema = baseResponseSchema
  .extend({
    removed_links: z.number().int().optional().meta({ description: 'The links deleted with the provider' }),
    stranded_users: z.number().int().optional().meta({
      description: 'The linked users who would have no login method left (on a refusal, or with force)',
    }),
  })
  .meta({ id: 'DeleteOidcProviderResponse' })

export type DeleteOidcProviderResponse = z.infer<typeof deleteOidcProviderResponseSchema>

export const oidcPublicProviderSchema = z
  .object({
    allow_signup: z.boolean(),
    display_name: z.string(),
    id: oidcProviderIdSchema,
    preset: oidcPresetSchema.nullable(),
  })
  .meta({ description: 'An enabled provider, as the login page lists it', id: 'OidcPublicProvider' })

export type OidcPublicProvider = z.infer<typeof oidcPublicProviderSchema>

export const oidcPublicProvidersResponseSchema = z
  .object({ providers: z.array(oidcPublicProviderSchema) })
  .meta({ id: 'OidcPublicProvidersResponse' })

export type OidcPublicProvidersResponse = z.infer<typeof oidcPublicProvidersResponseSchema>

export const oidcDiscoverBodySchema = z
  .object({
    email: z
      .string()
      .trim()
      .min(1)
      .max(EMAIL_MAX_LENGTH, `Email must be at most ${EMAIL_MAX_LENGTH} characters`)
      .refine((value) => emailFormatSchema.safeParse(value).success, { message: 'Not a valid email address' })
      .meta({ description: 'The email the visitor typed', example: 'me@example.com' }),
  })
  .meta({
    description:
      "Finds the sign-in provider for an email: WebFinger, then the domain's own OpenID Connect discovery document",
    id: 'OidcDiscoverBody',
  })

export type OidcDiscoverBody = z.infer<typeof oidcDiscoverBodySchema>

export const oidcDiscoverResponseSchema = baseResponseSchema
  .extend({
    found: z.boolean().optional().meta({ description: 'Whether a provider was found for the email' }),
    provider: oidcPublicProviderSchema.optional().meta({
      description: 'The provider to start the sign-in with, when one was found',
    }),
  })
  .meta({ id: 'OidcDiscoverResponse' })

export type OidcDiscoverResponse = z.infer<typeof oidcDiscoverResponseSchema>

export const loginNextBodySchema = z
  .object({
    identifier: z.string().trim().min(1).max(EMAIL_MAX_LENGTH).meta({
      description: 'What the visitor typed in the one sign-in field: a username or an email address',
      example: 'ada',
    }),
  })
  .meta({
    description:
      'The first step of signing in: the username or email typed, to learn how the sign-in goes on',
    id: 'LoginNextBody',
  })

export type LoginNextBody = z.infer<typeof loginNextBodySchema>

export const loginNextSteps = ['password', 'provider', 'no_provider', 'no_password'] as const

export const loginNextStepSchema = z.enum(loginNextSteps).meta({
  description:
    'password: ask for the password (with a button for each of `providers`, which may be empty); provider: sign in through one of `providers`, starting it with `login_hint` when given; no_provider: an email was typed and no sign-in provider was found for it, so ask for the username instead; no_password: this server has no password sign-in, so offer the passkey sign-in or ask for the email to find a provider',
  id: 'LoginNextStep',
})

export type LoginNextStep = z.infer<typeof loginNextStepSchema>

export const loginNextResponseSchema = baseResponseSchema
  .extend({
    login_hint: z.string().optional().meta({
      description:
        "The email the visitor typed, to pass on as the start's `login_hint`; only for a found provider",
    }),
    providers: z.array(oidcPublicProviderSchema).optional().meta({
      description:
        'The providers to offer: those linked to the account for a username, or the one found for an email',
    }),
    step: loginNextStepSchema.optional(),
  })
  .meta({ id: 'LoginNextResponse' })

export type LoginNextResponse = z.infer<typeof loginNextResponseSchema>

export const signInSettingsSchema = z
  .object({
    dynamic_registration: z.boolean().meta({
      description:
        'Whether sign-in may go through providers found from the email a user types, which Aurboda registers with by itself (dynamic client registration). Off: no new provider is registered and none found that way gets a new account or link; accounts linked already keep signing in',
    }),
    password_only_accounts: z.number().int().meta({
      description:
        'How many accounts have only a password to sign in with: no passkey and no linked provider. Read-only',
    }),
    password_sign_in: z.boolean().meta({
      description:
        'Whether passwords sign in (default true). Off: no password signup and no password change or reset; an account with only a password keeps signing in with it and is asked to add a passkey or link a provider after each sign-in. Passkeys are always allowed',
    }),
  })
  .meta({ description: "The server's sign-in settings", id: 'SignInSettings' })

export type SignInSettings = z.infer<typeof signInSettingsSchema>

export const signInSettingsResponseSchema = baseResponseSchema
  .extend({ settings: signInSettingsSchema })
  .meta({ id: 'SignInSettingsResponse' })

export type SignInSettingsResponse = z.infer<typeof signInSettingsResponseSchema>

export const updateSignInSettingsBodySchema = z
  .object({
    dynamic_registration: signInSettingsSchema.shape.dynamic_registration.optional(),
    password_sign_in: signInSettingsSchema.shape.password_sign_in.optional(),
  })
  .meta({
    description: 'The sign-in settings to change; an omitted one keeps its value',
    id: 'UpdateSignInSettingsBody',
  })

export type UpdateSignInSettingsBody = z.infer<typeof updateSignInSettingsBodySchema>

export const oidcClients = ['app'] as const

export const oidcClientSchema = z.enum(oidcClients).meta({
  description:
    'Who started the sign-in when it is not the web: app is the Android app, which the callback sends back to net.aurboda.oidc://callback with ?code= (a login), ?signup_code= (a new account), ?link_code= (a link) or ?error=',
  id: 'OidcClient',
})

export type OidcClient = z.infer<typeof oidcClientSchema>

/** Where the callback sends a sign-in the app started. Android's intent filter claims this scheme and host. */
export const OIDC_APP_CALLBACK_URL = 'net.aurboda.oidc://callback'

/** The web page a start with `confirm` comes back to. */
export const OIDC_CONFIRM_PATH = '/confirm/oidc'

const oidcLoginHintSchema = z.string().trim().min(1).max(EMAIL_MAX_LENGTH).meta({
  description:
    'The email the visitor typed, passed to the provider as `login_hint` so its sign-in starts with that account',
})

export const oidcStartBodySchema = z
  .object({
    client: oidcClientSchema.optional(),
    confirm: z.boolean().optional().meta({
      description:
        "The person is signed in and confirms it's them: the provider is asked to check again, and the answer comes back to the confirm page, or to the app with `client: app`, and never leads to a new account",
    }),
    invitation: invitationTokenSchema
      .optional()
      .meta({ description: 'The invitation token, carried to a signup on an invite-only server' }),
    login_hint: oidcLoginHintSchema.optional(),
  })
  .meta({ id: 'OidcStartBody' })

export type OidcStartBody = z.infer<typeof oidcStartBodySchema>

export const oidcLinkStartBodySchema = z
  .object({ client: oidcClientSchema.optional(), login_hint: oidcLoginHintSchema.optional() })
  .meta({
    description:
      'Begins linking a provider identity to the signed-in account. The Android app passes client: app, so the callback hands the link code back to the app',
    id: 'OidcLinkStartBody',
  })

export type OidcLinkStartBody = z.infer<typeof oidcLinkStartBodySchema>

export const oidcStartResponseSchema = baseResponseSchema
  .extend({
    authorization_url: z
      .string()
      .optional()
      .meta({ description: "Where to send the browser: the provider's sign-in" }),
    verifier: z.string().optional().meta({
      description:
        'Keep it in the browser that started the sign-in and send it with the one-time code: a code is only good together with the verifier of the start that led to it',
    }),
  })
  .meta({ id: 'OidcStartResponse' })

export type OidcStartResponse = z.infer<typeof oidcStartResponseSchema>

export const oidcCallbackQuerySchema = z
  .object({
    code: z.string().optional(),
    error: z.string().optional(),
    state: z.string().optional(),
  })
  .meta({ id: 'OidcCallbackQuery' })

export type OidcCallbackQuery = z.infer<typeof oidcCallbackQuerySchema>

export const oidcCodeSchema = z.string().min(1).max(200).meta({
  description: 'The one-time code the callback put in the web page URL fragment',
})

export const oidcVerifierSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/)
  .meta({
    description: 'The verifier the start of this sign-in answered with (43 base64url characters)',
    id: 'OidcVerifier',
  })

export const oidcExchangeBodySchema = z
  .object({ code: oidcCodeSchema, verifier: oidcVerifierSchema })
  .meta({ id: 'OidcExchangeBody' })

export type OidcExchangeBody = z.infer<typeof oidcExchangeBodySchema>

export const oidcLoginResponseSchema = baseResponseSchema
  .extend({
    is_admin: z.boolean().optional().meta({ description: 'Whether the user is an admin' }),
    token: z.string().optional().meta({ description: 'Authentication token' }),
    username: z.string().optional().meta({ description: 'The account signed in to' }),
  })
  .meta({ id: 'OidcLoginResponse' })

export type OidcLoginResponse = z.infer<typeof oidcLoginResponseSchema>

export const oidcSignupInfoQuerySchema = z
  .object({ code: oidcCodeSchema })
  .meta({ id: 'OidcSignupInfoQuery' })

export type OidcSignupInfoQuery = z.infer<typeof oidcSignupInfoQuerySchema>

export const oidcSignupInfoResponseSchema = baseResponseSchema
  .extend({
    display_name: z.string().optional().meta({ description: 'The name the provider gave, if any' }),
    email: z.string().optional().meta({ description: 'The email the provider gave, if any' }),
    provider_display_name: z.string().optional(),
    suggested_username: z.string().optional().meta({
      description: "The email's local part reduced to the username rule; empty when that fails or is taken",
    }),
  })
  .meta({ id: 'OidcSignupInfoResponse' })

export type OidcSignupInfoResponse = z.infer<typeof oidcSignupInfoResponseSchema>

export const oidcSignupBodySchema = z
  .object({
    code: oidcCodeSchema,
    display_name: displayNameInputSchema.optional(),
    username: z.string().trim().min(1).meta({ description: 'The username for the new account' }),
    verifier: oidcVerifierSchema,
  })
  .meta({ id: 'OidcSignupBody' })

export type OidcSignupBody = z.infer<typeof oidcSignupBodySchema>

export const oidcLinkCompleteBodySchema = z
  .object({ code: oidcCodeSchema, verifier: oidcVerifierSchema })
  .meta({
    description:
      "Completes a link: the code the provider's redirect put on /settings/oidc-link, and the verifier of the link start",
    id: 'OidcLinkCompleteBody',
  })

export type OidcLinkCompleteBody = z.infer<typeof oidcLinkCompleteBodySchema>

export const oidcLinkSchema = z
  .object({
    created_at: iso8601DateTimeSchema,
    email: z.string().nullable().meta({ description: 'The email as the provider last gave it' }),
    id: z.uuid(),
    last_login_at: iso8601DateTimeSchema.nullable(),
    provider_display_name: z.string(),
    provider_enabled: z.boolean().meta({
      description:
        'Whether the provider is turned on. While it is off the link cannot be used to log in, and login_methods does not count it',
    }),
    provider_id: oidcProviderIdSchema,
  })
  .meta({ description: "A sign-in provider identity linked to the user's account", id: 'OidcLink' })

export type OidcLink = z.infer<typeof oidcLinkSchema>

export const oidcLinksResponseSchema = baseResponseSchema
  .extend({
    links: z.array(oidcLinkSchema),
    login_methods: z.number().int().meta({
      description:
        'How many ways the user can log in: the password (unless the account was created through a provider), each passkey and each link to a provider that is turned on. The last one cannot be removed',
    }),
  })
  .meta({ id: 'OidcLinksResponse' })

export type OidcLinksResponse = z.infer<typeof oidcLinksResponseSchema>
