/**
 * The operations that create or change a way into the account: a token, a passkey, a linked
 * sign-in provider, an MCP client, the recovery address. They need a signed-in session. A request
 * with an API token is refused with 403, since what they hand out would outlive the revocation of
 * the token that asked for it. The backend's `sessionOnly` guard enforces it and the OpenAPI
 * generator documents the 403 from it.
 */
export const SESSION_ONLY_OPERATIONS = [
  'GET /auth/token',
  'POST /auth/tokens',
  'DELETE /auth/tokens/{id}',
  'POST /oauth/authorizations',
  'PUT /account/email',
  'POST /account/oidc/{provider}/link/start',
  'POST /account/oidc/link/complete',
  'DELETE /account/oidc/links/{id}',
  'POST /webauthn/register/options',
  'POST /webauthn/register/verify',
  'DELETE /webauthn/credentials/{id}',
] as const
