import type {
  ListenBrainzError,
  ListenBrainzStatusResponse,
  ListenBrainzValidateTokenResponse,
} from '@aurboda/api-spec'
import type { ErrorRequestHandler } from 'express'

import { json } from 'express'

import { type TypedRouter, typedRouter } from '../../typed-router.ts'
import { checkListenBrainzSubmission, listenBrainzToken, listensToScrobbles } from './listenbrainz.ts'
import {
  bodyErrorStatus,
  errorKind,
  receiveScrobbles,
  resolveToken,
  type ScrobbleReceiverDeps,
} from './receive.ts'

export const MAX_LISTENBRAINZ_BODY = '2mb'

const NO_HEADER: ListenBrainzError = { code: 401, error: 'You need to provide an Authorization header.' }
const BAD_TOKEN: ListenBrainzError = { code: 401, error: 'Invalid authorization token.' }
const NOT_STORED: ListenBrainzError = { code: 500, error: 'The listens could not be stored.' }
const OK: ListenBrainzStatusResponse = { status: 'ok' }

const listenBrainzBodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
  const status = bodyErrorStatus(err)
  if (status === 413) {
    res.status(413).json({ code: 413, error: `Payload too large: at most ${MAX_LISTENBRAINZ_BODY}.` })
    return
  }
  if (status === 400) {
    res.status(400).json({ code: 400, error: 'Cannot parse JSON document.' })
    return
  }
  next(err)
}

/** A ListenBrainz-compatible receiver: `submit-listens` and `validate-token`, authenticated with an API token. */
export const createListenBrainzRouter = (deps: ScrobbleReceiverDeps): TypedRouter => {
  const router = typedRouter()
  const now = deps.now ?? (() => new Date())

  router.post<Record<string, never>, ListenBrainzStatusResponse | ListenBrainzError, unknown>(
    '/1/submit-listens',
    json({ limit: MAX_LISTENBRAINZ_BODY }),
    async (req, res) => {
      try {
        const token = listenBrainzToken(req.get('authorization'))
        if (!token) {
          res.status(401).json(NO_HEADER)
          return
        }
        const user = await resolveToken(deps, token)
        if (!user) {
          res.status(401).json(BAD_TOKEN)
          return
        }
        const submission = checkListenBrainzSubmission(req.body)
        if (!submission.ok) {
          res.status(400).json({ code: 400, error: submission.error })
          return
        }
        const scrobbles = listensToScrobbles(submission.body, now())
        if (scrobbles.length > 0) {
          const refusal = await deps.readOnlyRefusal(user)
          if (refusal) {
            res.status(402).json({ code: 402, error: refusal.error })
            return
          }
        }
        await receiveScrobbles(deps, user, scrobbles)
        res.json(OK)
      } catch (error) {
        console.error('ListenBrainz listens could not be stored:', errorKind(error))
        res.status(500).json(NOT_STORED)
      }
    },
  )

  router.get<Record<string, never>, ListenBrainzValidateTokenResponse, unknown, { token?: string }>(
    '/1/validate-token',
    async (req, res) => {
      const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined
      const user = await resolveToken(deps, listenBrainzToken(req.get('authorization')) ?? queryToken).catch(
        (error: unknown) => {
          console.error('ListenBrainz token lookup failed:', errorKind(error))
          return null
        },
      )
      res.json(
        user
          ? { code: 200, message: 'Token valid.', user_name: user, valid: true }
          : { code: 200, message: 'Token invalid.', valid: false },
      )
    },
  )

  router.use(listenBrainzBodyErrors)

  return router
}
