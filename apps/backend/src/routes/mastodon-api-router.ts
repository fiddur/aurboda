/**
 * The part of Mastodon's client API a connected app publishes, edits, deletes and reads statuses
 * with (docs/mastodon-api.md). Its errors are Mastodon's `{ "error": "<sentence>" }`.
 */
import {
  feedPostMessageMaxLength,
  type MastodonAccount,
  type MastodonContext,
  type MastodonError,
  type MastodonInstance,
  type MastodonStatus,
  type MastodonStatusBody,
  mastodonStatusBodySchema,
  type MastodonStatusEditBody,
  mastodonStatusEditBodySchema,
} from '@aurboda/api-spec'

import type { ScopedAuth } from '../api/scoped-auth.ts'

import {
  type AppActor,
  createStatus,
  deleteStatus,
  editStatus,
  getAccount,
  getContext,
  getStatus,
  type StatusDeps,
  type StatusResult,
} from '../services/mastodon/statuses.ts'
import { type TypedRouter, typedRouter } from '../typed-router.ts'
import { noStore, readBody } from './app-request.ts'

export interface MastodonApiOptions {
  /** The host people's handles use. */
  domain: string
  version: string
  scopedAuth: ScopedAuth
  statuses: StatusDeps
  /** Notes in the person's audit log what an app did as them. */
  audit?: (user: string, message: string, details: Record<string, unknown>) => void
}

const UNREADABLE = 'The request body could not be read'

interface Answer<T> {
  status: (code: number) => { json: (body: T | MastodonError) => unknown }
}

const send = <T>(res: Answer<T>, result: StatusResult<T>): void => {
  if (result.ok) res.status(200).json(result.value)
  else res.status(result.code).json({ error: result.error })
}

const actorOf = (req: { user?: string; app_client_id?: string }): AppActor => ({
  client_id: req.app_client_id!,
  user: req.user!,
})

export const createMastodonApiRouter = ({
  audit,
  domain,
  scopedAuth,
  statuses,
  version,
}: MastodonApiOptions): TypedRouter => {
  const router = typedRouter()
  const mayWrite = scopedAuth(['write:statuses'])
  const audited = (
    actor: AppActor,
    message: string,
    result: StatusResult<MastodonStatus>,
  ): StatusResult<MastodonStatus> => {
    if (result.ok) audit?.(actor.user, message, { client_id: actor.client_id, status_id: result.value.id })
    return result
  }

  router.get<Record<string, never>, MastodonInstance>('/v2/instance', (_req, res) => {
    res.json({
      configuration: { statuses: { max_characters: feedPostMessageMaxLength } },
      domain,
      title: 'Aurboda',
      version,
    })
  })

  router.get<Record<string, never>, MastodonAccount | MastodonError>(
    '/v1/accounts/verify_credentials',
    noStore,
    scopedAuth(['profile', 'read:accounts']),
    async (req, res) => {
      res.json(await getAccount(statuses, req.user!))
    },
  )

  router.post<Record<string, never>, MastodonStatus | MastodonError, MastodonStatusBody>(
    '/v1/statuses',
    noStore,
    mayWrite,
    readBody(UNREADABLE),
    async (req, res) => {
      const parsed = mastodonStatusBodySchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        res.status(422).json({ error: parsed.error.issues[0].message })
        return
      }
      const actor = actorOf(req)
      const result = await createStatus(statuses, actor, parsed.data, req.get('idempotency-key'))
      const repeated = result.ok && !result.created
      send(res, repeated ? result : audited(actor, 'Post published by a connected app', result))
    },
  )

  router.put<{ id: string }, MastodonStatus | MastodonError, MastodonStatusEditBody>(
    '/v1/statuses/:id',
    noStore,
    mayWrite,
    readBody(UNREADABLE),
    async (req, res) => {
      const parsed = mastodonStatusEditBodySchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        res.status(422).json({ error: parsed.error.issues[0].message })
        return
      }
      const actor = actorOf(req)
      const edited = await editStatus(statuses, actor, req.params.id, parsed.data.status)
      send(res, audited(actor, 'Post edited by a connected app', edited))
    },
  )

  router.delete<{ id: string }, MastodonStatus | MastodonError>(
    '/v1/statuses/:id',
    noStore,
    mayWrite,
    async (req, res) => {
      const actor = actorOf(req)
      const deleted = await deleteStatus(statuses, actor, req.params.id)
      send(res, audited(actor, 'Post deleted by a connected app', deleted))
    },
  )

  router.get<{ id: string }, MastodonStatus | MastodonError>(
    '/v1/statuses/:id',
    noStore,
    async (req, res) => {
      send(res, await getStatus(statuses, req.params.id))
    },
  )

  router.get<{ id: string }, MastodonContext | MastodonError>(
    '/v1/statuses/:id/context',
    noStore,
    async (req, res) => {
      send(res, await getContext(statuses, req.params.id))
    },
  )

  return router
}
