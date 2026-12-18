import {
  addOidcProviderBodySchema,
  oidcProviderIdSchema,
  updateOidcProviderBodySchema,
  updateSignInSettingsBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import type { CentralDb } from '../services/central-db.ts'
import type { OidcProviderAdmin } from '../services/oidc-providers.ts'
import type { SignInSettingsAdmin } from '../services/sign-in-settings.ts'

import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

export const registerAdminOidcTools = (
  server: McpServer,
  user: string,
  centralDb: Pick<CentralDb, 'isAdmin'>,
  providers: OidcProviderAdmin,
  signInSettings: SignInSettingsAdmin,
) => {
  const requireAdmin = async (): Promise<string | null> =>
    (await centralDb.isAdmin(user)) ? null : 'Admin permission required'

  server.tool(
    'list_oidc_providers',
    'List the single sign-on (OpenID Connect) providers users can log in, link and sign up with, and the redirect URI to register with each provider. The client secret is never returned, only client_secret_set. Admin-only.',
    {},
    async () => {
      const denied = await requireAdmin()
      if (denied) return errorResponse(denied)
      return jsonResponse({
        providers: await providers.list(),
        redirect_uri: providers.redirectUri,
        success: true,
      })
    },
  )

  server.tool(
    'add_oidc_provider',
    'Add a single sign-on (OpenID Connect) provider. The issuer must be https and is checked by fetching its discovery document. Register the returned redirect_uri with the provider. For Google use issuer https://accounts.google.com and preset google. Admin-only.',
    { ...addOidcProviderBodySchema.shape },
    async (params) => {
      const denied = await requireAdmin()
      if (denied) return errorResponse(denied)
      const result = await providers.add(params)
      if (!result.ok) return errorResponse(result.error)
      return jsonResponse({ provider: result.provider, success: true })
    },
  )

  server.tool(
    'update_oidc_provider',
    'Change a single sign-on provider. An omitted field, the client secret included, keeps its value; a new issuer is checked like on add, and refused while accounts are linked to the provider (their links are keyed on the issuer). A provider found from an email (dynamic: true) can only be enabled, disabled or shown on the login page for everyone (show_on_login), which also lets it take signups and links while sign-in through found providers is off; show_on_login is refused for a configured provider. Admin-only.',
    {
      id: oidcProviderIdSchema.describe('Provider id, from list_oidc_providers'),
      ...updateOidcProviderBodySchema.shape,
    },
    async ({ id, ...fields }) => {
      const denied = await requireAdmin()
      if (denied) return errorResponse(denied)
      const result = await providers.update(id, fields)
      if (!result.ok) return errorResponse(result.error)
      return jsonResponse({ provider: result.provider, success: true })
    },
  )

  server.tool(
    'delete_oidc_provider',
    'Delete a single sign-on provider and every link to it. Refused when a linked user would be left with no way to log in, unless force is true. Admin-only.',
    {
      force: z
        .boolean()
        .optional()
        .describe('Delete even when a linked user would be left with no login method'),
      id: oidcProviderIdSchema.describe('Provider id, from list_oidc_providers'),
    },
    async ({ id, force }) => {
      const denied = await requireAdmin()
      if (denied) return errorResponse(denied)
      const result = await providers.remove(id, force === true)
      if (!result.ok) return errorResponse(result.error)
      return jsonResponse({
        removed_links: result.removed_links,
        stranded_users: result.stranded_users,
        success: true,
      })
    },
  )

  server.tool(
    'get_sign_in_settings',
    "Read the server's sign-in settings: dynamic_registration, whether sign-in may go through providers found from the email a user types, which Aurboda registers with by itself; password_sign_in, whether passwords sign in; and password_only_accounts, how many accounts have only a password (no passkey, no linked provider). Admin-only.",
    {},
    async () => {
      const denied = await requireAdmin()
      if (denied) return errorResponse(denied)
      return jsonResponse({ settings: await signInSettings.read(), success: true })
    },
  )

  server.tool(
    'update_sign_in_settings',
    "Change the server's sign-in settings; an omitted one keeps its value. dynamic_registration false registers no new provider from an email and lets no new account or link be made through one; accounts linked already keep signing in. password_sign_in false ends password signup and password changes, and a password then signs in only an account with no other way in, which is asked to add one; refused unless your own account has a passkey or an enabled linked provider. Passkeys are always allowed. Admin-only.",
    { ...updateSignInSettingsBodySchema.shape },
    async (params) => {
      const denied = await requireAdmin()
      if (denied) return errorResponse(denied)
      const result = await signInSettings.update(user, params)
      if (!result.ok) return errorResponse(result.error)
      return jsonResponse({ settings: result.settings, success: true })
    },
  )
}
