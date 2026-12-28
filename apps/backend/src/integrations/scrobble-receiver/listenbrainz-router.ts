import type {
  ListenBrainzError,
  ListenBrainzListenCountResponse,
  ListenBrainzListensQuery,
  ListenBrainzListensResponse,
  ListenBrainzPlayingNowResponse,
  ListenBrainzStatusResponse,
  ListenBrainzValidateTokenResponse,
} from '@aurboda/api-spec'
import type { ErrorRequestHandler, Request, Response } from 'express'

import { json } from 'express'

import type { ApiTokenVerdict } from '../../services/api-tokens.ts'

import { type TypedRouter, typedRouter } from '../../typed-router.ts'
import { parseListensQuery, scrobbleRowToListen, unixSeconds } from './listenbrainz-read.ts'
import { checkListenBrainzSubmission, listenBrainzToken, listensToScrobbles } from './listenbrainz.ts'
import {
  authorizeScrobbler,
  bodyErrorStatus,
  errorKind,
  receiveScrobbles,
  type ScrobbleReceiverDeps,
} from './receive.ts'

export const MAX_LISTENBRAINZ_BODY = '2mb'

const NO_HEADER: ListenBrainzError = { code: 401, error: 'You need to provide an Authorization header.' }
const BAD_TOKEN: ListenBrainzError = { code: 401, error: 'Invalid authorization token.' }
const NOT_STORED: ListenBrainzError = { code: 500, error: 'The listens could not be stored.' }
const NOT_READ: ListenBrainzError = { code: 500, error: 'The listens could not be read.' }
const OK: ListenBrainzStatusResponse = { status: 'ok' }

const noSuchUser = (name: string): ListenBrainzError => ({ code: 404, error: `Cannot find user: ${name}` })

const tokenError = (verdict: Exclude<ApiTokenVerdict, { outcome: 'accepted' }>): ListenBrainzError =>
  verdict.outcome === 'refused' ? { code: verdict.status, error: verdict.message } : BAD_TOKEN

/** The token's user; otherwise answers the error and gives null. */
const authorizeListener = async (
  deps: ScrobbleReceiverDeps,
  authorization: string | undefined,
  res: Response<ListenBrainzError>,
): Promise<string | null> => {
  const token = listenBrainzToken(authorization)
  if (!token) {
    res.status(401).json(NO_HEADER)
    return null
  }
  const verdict = await authorizeScrobbler(deps, token)
  if (verdict.outcome === 'accepted') return verdict.user
  const refusal = tokenError(verdict)
  res.status(refusal.code).json(refusal)
  return null
}

/**
 * The token's user when it is the one named in the path; otherwise answers the error and gives null.
 * Only one's own listens are listed, so another name is answered as ListenBrainz answers an unknown user.
 */
const authorizeUserRead = async (
  deps: ScrobbleReceiverDeps,
  req: Request<{ user_name: string }>,
  res: Response<ListenBrainzError>,
): Promise<string | null> => {
  const user = await authorizeListener(deps, req.get('authorization'), res)
  if (user !== null && user !== req.params.user_name) {
    res.status(404).json(noSuchUser(req.params.user_name))
    return null
  }
  return user
}

const validateTokenAnswer = (verdict: ApiTokenVerdict): ListenBrainzValidateTokenResponse => {
  if (verdict.outcome === 'accepted') {
    return { code: 200, message: 'Token valid.', user_name: verdict.user, valid: true }
  }
  const message = verdict.outcome === 'refused' ? verdict.message : 'Token invalid.'
  return { code: 200, message, valid: false }
}

const readFailed = (res: Response<ListenBrainzError>, error: unknown): void => {
  console.error('ListenBrainz listens could not be read:', errorKind(error))
  res.status(500).json(NOT_READ)
}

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

/**
 * A ListenBrainz-compatible receiver: `submit-listens`, `validate-token` and the token user's own listens,
 * authenticated with an API token.
 */
export const createListenBrainzRouter = (deps: ScrobbleReceiverDeps): TypedRouter => {
  const router = typedRouter()
  const now = deps.now ?? (() => new Date())

  router.post<Record<string, never>, ListenBrainzStatusResponse | ListenBrainzError, unknown>(
    '/1/submit-listens',
    json({ limit: MAX_LISTENBRAINZ_BODY }),
    async (req, res) => {
      try {
        const user = await authorizeListener(deps, req.get('authorization'), res)
        if (!user) return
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
      const token = listenBrainzToken(req.get('authorization')) ?? queryToken
      const verdict = await authorizeScrobbler(deps, token).catch((error: unknown): ApiTokenVerdict => {
        console.error('ListenBrainz token lookup failed:', errorKind(error))
        return { outcome: 'unknown' }
      })
      res.json(validateTokenAnswer(verdict))
    },
  )

  router.get<
    { user_name: string },
    ListenBrainzListensResponse | ListenBrainzError,
    unknown,
    ListenBrainzListensQuery
  >('/1/user/:user_name/listens', async (req, res) => {
    try {
      const user = await authorizeUserRead(deps, req, res)
      if (!user) return
      const parsed = parseListensQuery(req.query)
      if (!parsed.ok) {
        res.status(400).json({ code: 400, error: parsed.error })
        return
      }
      const [rows, span] = await Promise.all([deps.listScrobbles(user, parsed.page), deps.scrobbleSpan(user)])
      res.json({
        payload: {
          count: rows.length,
          latest_listen_ts: span.latest ? unixSeconds(span.latest) : 0,
          listens: rows.map((row) => scrobbleRowToListen(row, user)),
          oldest_listen_ts: span.oldest ? unixSeconds(span.oldest) : 0,
          user_id: user,
        },
      })
    } catch (error) {
      readFailed(res, error)
    }
  })

  router.get<{ user_name: string }, ListenBrainzPlayingNowResponse | ListenBrainzError>(
    '/1/user/:user_name/playing-now',
    async (req, res) => {
      try {
        const user = await authorizeUserRead(deps, req, res)
        if (!user) return
        res.json({ payload: { count: 0, listens: [], playing_now: true, user_id: user } })
      } catch (error) {
        readFailed(res, error)
      }
    },
  )

  router.get<{ user_name: string }, ListenBrainzListenCountResponse | ListenBrainzError>(
    '/1/user/:user_name/listen-count',
    async (req, res) => {
      try {
        const user = await authorizeUserRead(deps, req, res)
        if (!user) return
        const { count } = await deps.scrobbleSpan(user)
        res.json({ payload: { count } })
      } catch (error) {
        readFailed(res, error)
      }
    },
  )

  router.use(listenBrainzBodyErrors)

  return router
}
