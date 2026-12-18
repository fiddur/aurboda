/**
 * The operations that create or change a way into the account: a token, a passkey, a linked
 * sign-in provider, an MCP client, the recovery address, the password. They need a signed-in session. A request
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
  'POST /account/password',
  'DELETE /account/password',
  'POST /account/oidc/{provider}/link/start',
  'POST /account/oidc/link/complete',
  'DELETE /account/oidc/links/{id}',
  'POST /webauthn/register/options',
  'POST /webauthn/register/verify',
  'DELETE /webauthn/credentials/{id}',
] as const

/**
 * The MCP twins of those operations, refused alike to a request with an API token. Kept by hand,
 * since `MCP_TWINS` is spec tooling left out of the built package: `mcp-twins.test.ts` fails when
 * this is not exactly the tools `MCP_TWINS` maps to one of them.
 */
export const SESSION_ONLY_TOOLS = ['set_my_email'] as const
