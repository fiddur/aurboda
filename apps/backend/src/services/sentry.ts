/**
 * Sentry initialization. DSN is read from server_settings at startup —
 * admins configure it via Admin Settings. Changes take effect on the next
 * backend restart (Sentry SDK is initialized once per process).
 *
 * Scope is intentionally errors-only, with no tracing: because `Sentry.init`
 * runs inside `main()` after all module imports, OpenTelemetry-based
 * auto-instrumentation (express/db tracing) will not patch. The SDK's HTTP and
 * console integrations do not depend on that order: events carry the request
 * they happened in, and breadcrumbs of outgoing requests and console output.
 * `scrubEvent` and `scrubBreadcrumb` decide what of those leaves the server.
 * Errors are captured from the explicit
 * `setupExpressErrorHandler` path plus the process-level guards in `api.ts`
 * (unhandled rejections, uncaught exceptions, startup and post-listen
 * failures). Enabling tracing later would require `node --import
 * ./instrument.ts` with an env-bootstrapped DSN. See docs/sentry.md.
 */
import * as Sentry from '@sentry/node'

import type { CentralDb } from './central-db.ts'

type Event = Parameters<NonNullable<Sentry.NodeOptions['beforeSend']>>[0]

const SENT_HEADERS = new Set(['accept', 'content-length', 'content-type', 'host', 'user-agent'])

const withoutQuery = (url: string): string => url.replace(/[?#].*$/s, '')

const scrubRequest = (request: NonNullable<Event['request']>): Event['request'] => {
  const { cookies: _cookies, data: _data, query_string: _query, headers, url, ...rest } = request
  return {
    ...rest,
    ...(headers && {
      headers: Object.fromEntries(
        Object.entries(headers).filter(([name]) => SENT_HEADERS.has(name.toLowerCase())),
      ),
    }),
    ...(url !== undefined && { url: withoutQuery(url) }),
  }
}

const scrubUser = ({ id, username }: NonNullable<Event['user']>): Event['user'] =>
  id === undefined && username === undefined
    ? undefined
    : { ...(id !== undefined && { id }), ...(username !== undefined && { username }) }

/**
 * What of a request leaves the server is decided here rather than by `sendDefaultPii`: that option
 * does not filter the request's headers, cookies or body in every SDK version.
 */
export const scrubEvent = (event: Event): Event => {
  const { request, user, ...rest } = event
  const keptUser = user && scrubUser(user)
  return { ...rest, ...(request && { request: scrubRequest(request) }), ...(keptUser && { user: keptUser }) }
}

const URL_KEYS = ['url', 'http.url']

/** Some providers take their API key in the query string of the request. */
export const scrubBreadcrumb = (breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb => {
  if (!breadcrumb.data) return breadcrumb
  const { 'http.fragment': _fragment, 'http.query': _query, ...data } = breadcrumb.data
  const urls = URL_KEYS.filter((key) => typeof data[key] === 'string').map((key) => [
    key,
    withoutQuery(data[key]),
  ])
  return { ...breadcrumb, data: { ...data, ...Object.fromEntries(urls) } }
}

/**
 * Sentry's own process-level integrations, disabled because `api.ts` installs
 * its own handlers that capture and flush before exiting. Left enabled they
 * would capture the same crash a second time (they stop *exiting* once another
 * listener is registered, but still report), producing two events per crash.
 */
const OWN_PROCESS_HANDLER_INTEGRATIONS = ['OnUncaughtException', 'OnUnhandledRejection']

export const initSentry = async (centralDb: CentralDb): Promise<boolean> => {
  const dsn = await centralDb.getServerSetting('sentry_dsn')
  if (!dsn) return false
  Sentry.init({
    beforeBreadcrumb: scrubBreadcrumb,
    beforeSend: scrubEvent,
    dsn,
    integrations: (defaults) =>
      defaults
        .filter((integration) => !OWN_PROCESS_HANDLER_INTEGRATIONS.includes(integration.name))
        .map((integration) =>
          integration.name === 'Http'
            ? Sentry.httpIntegration({ maxIncomingRequestBodySize: 'none' })
            : integration,
        ),
    sendDefaultPii: false,
  })
  console.info('🛡️ Sentry error reporting enabled')
  return true
}

export { Sentry }
