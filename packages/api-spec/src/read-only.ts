const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

const ALLOWED_POSTS = new Set([
  '/account/email/verification',
  '/account/password',
  '/auth/confirmation/wait',
  '/auth/session/renew',
  '/auth/sessions/revoke-all',
  '/auth/tokens',
  '/autoshare-rules/preview',
  '/check-ins/schedule-preview',
  '/correlations/continuous',
  '/correlations/event-probability',
  '/correlations/generic',
  '/deduction-rules/preview',
  '/feed/articles/preview',
  '/feed/dashboards/preview',
  '/feed/exercises/preview',
  '/food-items/by-barcode',
  '/food-items/recipe-ingredients',
  '/food-items/recipe-preview',
  '/goals/preview',
  '/notifications/push/subscriptions',
  '/notifications/push/test',
  '/oauth/authorizations',
])
const ACTIVITY_SHARE_PREVIEW = /^\/feed\/activities\/[^/]+\/preview$/
const NOTIFICATION_READ = /^\/notifications\/(read-all|[^/]+\/read)$/
const NOTIFICATION_PREFERENCE = /^\/notifications\/types\/[^/]+$/
const PUSH_SUBSCRIPTION = /^\/notifications\/push\/subscriptions\/[^/]+$/
const API_TOKEN = /^\/auth\/tokens\/[^/]+$/
const OAUTH_CONNECTION = /^\/oauth\/connections\/[^/]+$/
const HEALTH_BRIDGE_DEVICE = /^\/health-bridge\/devices\/[^/]+$/

const isAllowedForAnyWrite = (path: string): boolean =>
  path === '/export' ||
  path.startsWith('/export/') ||
  path.startsWith('/webauthn/') ||
  path.startsWith('/account/oidc/')

const ALLOWED_WRITES: Record<string, readonly ((path: string) => boolean)[]> = {
  DELETE: [
    (path) => path === '/account' || path === '/account/',
    (path) => PUSH_SUBSCRIPTION.test(path),
    (path) => API_TOKEN.test(path),
    (path) => HEALTH_BRIDGE_DEVICE.test(path),
    (path) => OAUTH_CONNECTION.test(path),
  ],
  PATCH: [(path) => API_TOKEN.test(path)],
  POST: [
    (path) => ALLOWED_POSTS.has(path),
    (path) => ACTIVITY_SHARE_PREVIEW.test(path),
    (path) => NOTIFICATION_READ.test(path),
  ],
  PUT: [(path) => path === '/account/email', (path) => NOTIFICATION_PREFERENCE.test(path)],
}

/**
 * Whether a request is allowed for a read-only account: every read, plus the look-ups, calculations and
 * previews that store nothing of the account's, exporting the data, deleting the account, managing passkeys,
 * linked sign-in providers and API tokens (creating one stores no user data, and changing or revoking one is a
 * security action), changing the password (a security action), renewing the session and signing out everywhere,
 * starting the wait of a session that cannot confirm (an expired account can still be exported and deleted),
 * revoking a paired Health Bridge device or disconnecting an app (security actions too), setting and verifying
 * the account's email and managing its notification preferences and browser push (so an expired account can
 * still be reached about renewing: push is how it hears that its plan needs renewing), marking notifications
 * read (the reminders about its plan are addressed to exactly this account), and allowing an MCP client (it
 * stores none of the account's data). A notification's actions stay refused, since running one writes data. The
 * backend's account gate enforces it and the OpenAPI generator documents its 402 from it.
 */
export const isAllowedWhenReadOnly = (method: string, path: string): boolean => {
  const verb = method.toUpperCase()
  if (SAFE_METHODS.has(verb) || isAllowedForAnyWrite(path)) return true
  return (ALLOWED_WRITES[verb] ?? []).some((allowed) => allowed(path))
}
