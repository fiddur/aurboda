/**
 * The operations that create or change a way into the account (a token, a passkey, a linked sign-in
 * provider, an MCP client, a paired device, the recovery address, the password, the sessions), hand out
 * the whole account, send its notifications to a browser, end an account, or change the server's settings
 * or who can sign in to it. They need a signed-in session. A request with an API token is refused with
 * 403, and an API token or a connected MCP client is refused their MCP twins, since what they do would
 * outlive the revocation of the credential that asked for it. `GET /auth/confirmation` changes nothing: it is
 * here because its answer is about the session that asks, as is the wait `POST /auth/confirmation/wait` starts.
 * The backend's `sessionOnly` guard enforces the 403 and the OpenAPI generator documents it.
 */
export const SESSION_ONLY_OPERATIONS = [
  'GET /auth/confirmation',
  'GET /auth/token',
  'POST /auth/confirmation/wait',
  'POST /auth/session/renew',
  'POST /auth/sessions/revoke-all',
  'POST /auth/tokens',
  'DELETE /auth/tokens/{id}',
  'PATCH /auth/tokens/{id}',
  'POST /oauth/authorizations',
  'DELETE /account',
  'POST /export/dump-link',
  'POST /health-bridge/pairings',
  'POST /notifications/push/subscriptions',
  'PUT /account/email',
  'POST /account/password',
  'DELETE /account/password',
  'POST /account/oidc/{provider}/link/start',
  'POST /account/oidc/link/complete',
  'DELETE /account/oidc/links/{id}',
  'POST /webauthn/register/options',
  'POST /webauthn/register/verify',
  'DELETE /webauthn/credentials/{id}',
  'PATCH /admin/settings',
  'POST /admin/invitations',
  'POST /admin/invitations/cancel',
  'POST /admin/oidc-providers',
  'PUT /admin/oidc-providers/{id}',
  'DELETE /admin/oidc-providers/{id}',
  'PATCH /admin/sign-in-settings',
  'DELETE /admin/users/{username}',
  'POST /admin/users/{username}/sessions/revoke-all',
] as const

/**
 * The MCP twins of those operations, refused to an API token or a connected MCP client. `mcp-twins.test.ts`
 * fails when this is not exactly the tools `MCP_TWINS` maps to one of them.
 */
export const SESSION_ONLY_TOOLS = [
  'add_oidc_provider',
  'create_health_bridge_pairing',
  'delete_my_account',
  'delete_oidc_provider',
  'delete_user',
  'export_data_dump',
  'revoke_user_sessions',
  'set_my_email',
  'update_oidc_provider',
  'update_sign_in_settings',
] as const
