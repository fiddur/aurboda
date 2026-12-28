import type { ErrorRequestHandler, Response } from 'express'

import { urlencoded } from 'express'

import type { ApiTokenVerdict } from '../../services/api-tokens.ts'

import { type TypedRouter, typedRouter } from '../../typed-router.ts'
import {
  AUDIOSCROBBLER_ERRORS,
  type AudioscrobblerJson,
  type AudioscrobblerParams,
  type AudioscrobblerReply,
  errorReply,
  mergeParams,
  nowPlayingReply,
  parseScrobbleParams,
  responseFormat,
  scrobblesReply,
  sessionReply,
} from './audioscrobbler.ts'
import {
  authorizeScrobbler,
  bodyErrorStatus,
  errorKind,
  receiveScrobbles,
  type ScrobbleReceiverDeps,
} from './receive.ts'

export const MAX_AUDIOSCROBBLER_BODY = '1mb'

/** 403 with Last.fm's code whatever is wrong with the token, an expired one too: its clients read the code. */
const tokenRefusal = (verdict: ApiTokenVerdict, error: { code: number; message: string }) =>
  errorReply(403, error, verdict.outcome === 'refused' ? verdict.message : undefined)

/**
 * One Last.fm 2.0 API call. `api_key` and `api_sig` are not checked: each app signs with its own
 * Last.fm secret, which no other server can know. The session key is the API token itself, so
 * revoking the token stops the app.
 */
export const answerAudioscrobblerCall = async (
  deps: ScrobbleReceiverDeps,
  params: AudioscrobblerParams,
): Promise<AudioscrobblerReply> => {
  const method = params.method?.toLowerCase()
  const now = deps.now ?? (() => new Date())

  if (method === 'auth.getmobilesession') {
    const token = params.password
    const verdict = await authorizeScrobbler(deps, token)
    return verdict.outcome === 'accepted' && token
      ? sessionReply(verdict.user, token)
      : tokenRefusal(verdict, AUDIOSCROBBLER_ERRORS.authFailed)
  }
  if (method !== 'track.scrobble' && method !== 'track.updatenowplaying') {
    return errorReply(400, AUDIOSCROBBLER_ERRORS.invalidMethod)
  }

  const verdict = await authorizeScrobbler(deps, params.sk)
  if (verdict.outcome !== 'accepted') return tokenRefusal(verdict, AUDIOSCROBBLER_ERRORS.badSession)
  const { user } = verdict
  if (method === 'track.updatenowplaying') return nowPlayingReply(params)

  const parsed = parseScrobbleParams(params, now())
  if (!parsed.ok) return errorReply(400, AUDIOSCROBBLER_ERRORS.invalidParameters)
  const scrobbles = parsed.entries.flatMap((entry) => (entry.scrobble ? [entry.scrobble] : []))
  if (scrobbles.length > 0) {
    const refusal = await deps.readOnlyRefusal(user)
    if (refusal) return errorReply(402, AUDIOSCROBBLER_ERRORS.temporary, refusal.error)
  }
  await receiveScrobbles(deps, user, scrobbles)
  return scrobblesReply(parsed.entries)
}

const send = (
  res: Response<AudioscrobblerJson | string>,
  format: 'json' | 'xml',
  reply: AudioscrobblerReply,
) => {
  res.status(reply.status)
  if (format === 'json') res.json(reply.json)
  else res.type('text/xml; charset=utf-8').send(reply.xml)
}

const sendFailure = (res: Response<AudioscrobblerJson | string>, format: 'json' | 'xml', error: unknown) => {
  console.error('Audioscrobbler call failed:', errorKind(error))
  send(res, format, errorReply(500, AUDIOSCROBBLER_ERRORS.temporary))
}

const audioscrobblerBodyErrors: ErrorRequestHandler = (err, req, res, next) => {
  const status = bodyErrorStatus(err)
  if (status === null) {
    next(err)
    return
  }
  const message = status === 413 ? `Request too large: at most ${MAX_AUDIOSCROBBLER_BODY}` : undefined
  send(
    res,
    responseFormat(mergeParams(req.query, undefined)),
    errorReply(status, AUDIOSCROBBLER_ERRORS.invalidParameters, message),
  )
}

/** A Last.fm 2.0 (Audioscrobbler, as GNU FM and Libre.fm speak it) receiver, authenticated with an API token. */
export const createAudioscrobblerRouter = (deps: ScrobbleReceiverDeps): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, AudioscrobblerJson | string>('/2.0', async (req, res) => {
    const params = mergeParams(req.query, undefined)
    await answerAudioscrobblerCall(deps, params).then(
      (reply) => send(res, responseFormat(params), reply),
      (error: unknown) => sendFailure(res, responseFormat(params), error),
    )
  })

  router.post<Record<string, never>, AudioscrobblerJson | string, unknown>(
    '/2.0',
    urlencoded({ extended: false, limit: MAX_AUDIOSCROBBLER_BODY }),
    async (req, res) => {
      const params = mergeParams(req.query, req.body)
      await answerAudioscrobblerCall(deps, params).then(
        (reply) => send(res, responseFormat(params), reply),
        (error: unknown) => sendFailure(res, responseFormat(params), error),
      )
    },
  )

  router.use(audioscrobblerBodyErrors)

  return router
}
