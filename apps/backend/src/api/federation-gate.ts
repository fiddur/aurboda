/**
 * Gate the `@fedify/express` integration so it only runs for the routes Fedify
 * actually owns.
 *
 * `integrateFederation` must be mounted BEFORE `express.json()` so Fedify sees
 * the raw body of signed inbox POSTs. Before 2.4 it siphoned the body of every
 * non-GET request it saw into a web stream, which hung `express.json()` on a
 * large one (a Health Connect batch). 2.4 reads the body lazily and puts it back,
 * and the gate keeps that machinery away from routes Fedify has no part in.
 */
import type { RequestHandler } from 'express'

/**
 * Whether `path` is served by the Fedify federation surface (see
 * `services/activitypub/federation.ts`): the per-user actor and everything
 * mounted under it (inbox, outbox, followers, following, feed objects), the
 * instance actor's `/actor` alias, the shared inbox, and WebFinger / NodeInfo
 * discovery.
 *
 * Must stay a superset of every dispatcher/listener path registered on the
 * federation object — a missed path would silently stop reaching Fedify.
 */
export const isFederationRequest = (path: string): boolean =>
  path === '/inbox' ||
  path === '/actor' ||
  path.startsWith('/users/') ||
  path.startsWith('/.well-known/webfinger') ||
  path.startsWith('/.well-known/nodeinfo') ||
  path.startsWith('/nodeinfo')

/** Wrap the Fedify middleware so non-federation requests skip it entirely. */
export const gateFederation =
  (federation: RequestHandler): RequestHandler =>
  (req, res, next) =>
    isFederationRequest(req.path) ? federation(req, res, next) : next()
