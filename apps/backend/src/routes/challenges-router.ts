/**
 * Hosts create/manage challenges (members live in the host's DB); any user joins
 * by URL (local shortcut when the host is this instance, else federated). The
 * host is always a member of their own challenge.
 */
import {
  type BaseResponse,
  type ChallengeMembersResponse,
  type ChallengeOwnTestsResponse,
  type ChallengeParticipationResponse,
  type ChallengeParticipationsResponse,
  type ChallengePreviewQuery,
  challengePreviewQuerySchema,
  type ChallengePreviewResponse,
  type ChallengeResponse,
  type ChallengesResponse,
  type ChallengeStandingsQuery,
  challengeStandingsQuerySchema,
  type ChallengeStandingsResponse,
  type ChallengeCommentBody,
  challengeCommentBodySchema,
  type ChallengePostFollowBody,
  challengePostFollowBodySchema,
  type ChallengePostFollowResponse,
  type ChallengeThreadEntryResponse,
  type ChallengeThreadHideBody,
  challengeThreadHideBodySchema,
  type ChallengeThreadHideQuery,
  challengeThreadHideQuerySchema,
  type ChallengeThreadQuery,
  challengeThreadQuerySchema,
  type ChallengeThreadResponse,
  type CreateChallengeBody,
  createChallengeBodySchema,
  type DiscoverChallengesResponse,
  type JoinChallengeBody,
  joinChallengeBodySchema,
  type UpdateChallengeBody,
  updateChallengeBodySchema,
  type UpdateChallengeParticipationBody,
  updateChallengeParticipationBodySchema,
  type JoinedChallengeResponse,
} from '@aurboda/api-spec'

import type { ChallengeRecord } from '../db/index.ts'
import type { AdminSay } from '../services/bearer-user.ts'
import type { DiscoverChallenges } from '../services/challenge-discovery.ts'
import type { FeedDeliver } from './feed-router.ts'

import { singleUpload } from '../api/upload.ts'
import {
  createChallenge,
  deleteChallengeBanner,
  getChallengeById,
  listChallenges,
  removeChallengeMember,
  upsertChallengeMember,
} from '../db/index.ts'
import { isAllowedImageType } from '../services/avatar.ts'
import { CHALLENGE_BANNER_MAX_BYTES, setChallengeBanner } from '../services/challenge-banner.ts'
import { challengeCardError } from '../services/challenge-card-check.ts'
import {
  JoinChallengeError,
  joinChallenge,
  leaveChallenge,
  previewChallenge,
} from '../services/challenge-federation.ts'
import { listParticipationsFresh } from '../services/challenge-participation-sync.ts'
import { getOwnChallengeTests } from '../services/challenge-scorecard.ts'
import { serializeChallenge } from '../services/challenge-serialize.ts'
import { serializeParticipation, toSpecFields } from '../services/challenge-spec.ts'
import { createThreadDeps, type ThreadFederation } from '../services/challenge-thread-remote.ts'
import {
  addChallengeComment,
  readChallengeThread,
  setChallengePostFollowing,
  setChallengeThreadEntryHidden,
} from '../services/challenge-thread.ts'
import { LOCKED_MESSAGES, updateHostedChallenge } from '../services/challenge-update.ts'
import {
  announcedChallengeUrls,
  deleteHostedChallenge,
  hostedChallengeUrl,
  switchChallengeUpdates,
  setParticipationUpdates,
} from '../services/challenge-updates-switch.ts'
import { getHostedChallengeMembers, getHostedChallengeStandings } from '../services/hosted-challenge.ts'
import {
  createJoinedChallengeDeps,
  getJoinedChallenge,
  type JoinedChallengeDeps,
} from '../services/joined-challenge.ts'
import { buildProfileUrl } from '../services/share-urls.ts'
import { visibilityToIsPublic } from '../services/visibility.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

const bannerUpload = singleUpload({ field: 'banner', fields: 2, fileSize: CHALLENGE_BANNER_MAX_BYTES })

const joinErrorStatus = (error: JoinChallengeError): 400 | 404 | 502 =>
  error.kind === 'invalid_url' ? 400 : error.kind === 'not_found' ? 404 : 502

export const createChallengesRouter = (
  authMiddleware: AnyMiddleware,
  webHost: string,
  apiBaseUrl: string,
  discoverChallenges: DiscoverChallenges,
  threadOpts: {
    adminSay?: AdminSay
    deliver?: FeedDeliver
    federation?: ThreadFederation
    joined?: JoinedChallengeDeps
  } = {},
): TypedRouter => {
  const router = typedRouter()
  const thread = createThreadDeps({ deliver: threadOpts.deliver, webHost, ...threadOpts.federation })
  const { adminSay = { acts: async () => false, sees: async () => false } } = threadOpts
  const joined = threadOpts.joined ?? createJoinedChallengeDeps()

  const presented = async (user: string, record: ChallengeRecord) =>
    serializeChallenge(record, webHost, user, await announcedChallengeUrls(user))

  router.get<Record<string, never>, ChallengesResponse>('/', authMiddleware, async (req, res) => {
    const user = req.user!
    const [records, announced] = await Promise.all([listChallenges(user), announcedChallengeUrls(user)])
    res.json({
      challenges: records.map((r) => serializeChallenge(r, webHost, user, announced)),
      success: true,
    })
  })

  router.post<Record<string, never>, ChallengeResponse, CreateChallengeBody>(
    '/',
    authMiddleware,
    validateBody(createChallengeBodySchema),
    async (req, res) => {
      const user = req.user!
      const cardError = challengeCardError(req.body.spec)
      if (cardError) return res.status(400).json({ error: cardError, success: false })
      const record = await createChallenge(user, {
        announce_winner: req.body.announce_winner,
        end_ts: new Date(req.body.end_ts),
        is_public: visibilityToIsPublic(req.body.visibility),
        name: req.body.name,
        spec: toSpecFields(req.body.spec),
        start_ts: new Date(req.body.start_ts),
        timezone: req.body.timezone,
      })
      // The host is always a member of their own challenge.
      await upsertChallengeMember(user, record.id, {
        display_name: user,
        identity_base_url: buildProfileUrl(webHost, user),
        kind: 'local',
        local_user: user,
      })
      await switchChallengeUpdates(
        user,
        { challenge_url: hostedChallengeUrl(webHost, user, record.slug), spec: record.spec },
        req.body.announce_updates,
      )
      res.json({ challenge: await presented(user, record), success: true })
    },
  )

  // These before `/:id`, or "discover" would be looked up as challenge ids.
  router.get<Record<string, never>, DiscoverChallengesResponse>(
    '/discover',
    authMiddleware,
    async (req, res) => {
      const result = await discoverChallenges(req.user!)
      res.json({ ...result, success: true })
    },
  )

  router.get<Record<string, never>, ChallengePreviewResponse, unknown, ChallengePreviewQuery>(
    '/preview',
    authMiddleware,
    validateQuery(challengePreviewQuerySchema),
    async (req, res) => {
      try {
        const challenge = await previewChallenge({ challengeUrl: req.query.challenge_url, webHost })
        res.json({ challenge, success: true })
      } catch (error) {
        if (error instanceof JoinChallengeError) {
          return res.status(joinErrorStatus(error)).json({ error: error.message, success: false })
        }
        throw error
      }
    },
  )

  router.get<Record<string, never>, ChallengeOwnTestsResponse, unknown, ChallengePreviewQuery>(
    '/own-tests',
    authMiddleware,
    validateQuery(challengePreviewQuerySchema),
    async (req, res) => {
      const result = await getOwnChallengeTests({
        challengeUrl: req.query.challenge_url,
        now: new Date(),
        user: req.user!,
        webHost,
      })
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.setHeader('Cache-Control', 'no-store')
      res.json({ areas: result.areas, success: true })
    },
  )

  // The comment thread, before `/:id` like the routes above.
  router.get<Record<string, never>, ChallengeThreadResponse, unknown, ChallengeThreadQuery>(
    '/thread',
    authMiddleware,
    validateQuery(challengeThreadQuerySchema),
    async (req, res) => {
      const user = req.user!
      const result = await readChallengeThread(
        thread,
        user,
        req.query.challenge_url,
        req.query.cursor,
        await adminSay.sees(req),
      )
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      const { ok: _ok, ...view } = result
      res.setHeader('Cache-Control', 'no-store')
      res.json({ ...view, success: true })
    },
  )

  router.post<Record<string, never>, ChallengeThreadEntryResponse, ChallengeCommentBody>(
    '/thread/comments',
    authMiddleware,
    validateBody(challengeCommentBodySchema),
    async (req, res) => {
      const result = await addChallengeComment(thread, req.user!, req.body)
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.status(201).json({ entry: result.entry, success: true })
    },
  )

  router.post<{ entryId: string }, ChallengeThreadEntryResponse, ChallengeThreadHideBody>(
    '/thread/entries/:entryId/hidden',
    authMiddleware,
    validateBody(challengeThreadHideBodySchema),
    async (req, res) => {
      const user = req.user!
      const result = await setChallengeThreadEntryHidden(
        thread,
        user,
        () => adminSay.acts(req),
        req.body.challenge_url,
        req.params.entryId,
        true,
      )
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ entry: result.entry, success: true })
    },
  )

  router.delete<{ entryId: string }, ChallengeThreadEntryResponse, unknown, ChallengeThreadHideQuery>(
    '/thread/entries/:entryId/hidden',
    authMiddleware,
    validateQuery(challengeThreadHideQuerySchema),
    async (req, res) => {
      const user = req.user!
      const result = await setChallengeThreadEntryHidden(
        thread,
        user,
        () => adminSay.acts(req),
        req.query.challenge_url,
        req.params.entryId,
        false,
      )
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ entry: result.entry, success: true })
    },
  )

  router.put<{ entryId: string }, ChallengePostFollowResponse, ChallengePostFollowBody>(
    '/thread/entries/:entryId/following',
    authMiddleware,
    validateBody(challengePostFollowBodySchema),
    async (req, res) => {
      const result = await setChallengePostFollowing(
        thread,
        req.user!,
        req.body.challenge_url,
        req.params.entryId,
        req.body.following,
      )
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ following: result.following, success: true })
    },
  )

  router.get<{ id: string }, ChallengeResponse>('/:id', authMiddleware, async (req, res) => {
    const user = req.user!
    const record = await getChallengeById(user, req.params.id)
    if (!record) return res.status(404).json({ error: 'Challenge not found', success: false })
    res.json({ challenge: await presented(user, record), success: true })
  })

  router.put<{ id: string }, ChallengeResponse, UpdateChallengeBody>(
    '/:id',
    authMiddleware,
    validateBody(updateChallengeBodySchema),
    async (req, res) => {
      const user = req.user!
      const b = req.body
      const cardError = b.spec ? challengeCardError(b.spec) : null
      if (cardError) return res.status(400).json({ error: cardError, success: false })
      const result = await updateHostedChallenge(
        user,
        req.params.id,
        {
          announce_winner: b.announce_winner,
          end_ts: b.end_ts ? new Date(b.end_ts) : undefined,
          is_public: b.visibility === undefined ? undefined : visibilityToIsPublic(b.visibility),
          name: b.name,
          spec: b.spec ? toSpecFields(b.spec) : undefined,
          start_ts: b.start_ts ? new Date(b.start_ts) : undefined,
          timezone: b.timezone,
        },
        { webHost },
      )
      if (result.status === 'not_found') {
        return res.status(404).json({ error: 'Challenge not found', success: false })
      }
      if (result.status !== 'updated') {
        return res.status(409).json({ error: LOCKED_MESSAGES[result.status], success: false })
      }
      const { slug, spec } = result.record
      await switchChallengeUpdates(
        user,
        { challenge_url: hostedChallengeUrl(webHost, user, slug), spec },
        b.announce_updates,
      )
      res.json({ challenge: await presented(user, result.record), success: true })
    },
  )

  router.delete<{ id: string }, ChallengeResponse>('/:id', authMiddleware, async (req, res) => {
    const user = req.user!
    const deleted = await deleteHostedChallenge(user, req.params.id, webHost)
    if (!deleted) return res.status(404).json({ error: 'Challenge not found', success: false })
    res.json({ success: true })
  })

  router.post<{ id: string }, ChallengeResponse>(
    '/:id/banner',
    authMiddleware,
    bannerUpload,
    async (req, res) => {
      const user = req.user!
      const file = req.file
      if (!file) return res.status(400).json({ error: 'No file uploaded', success: false })
      if (!isAllowedImageType(file.mimetype)) {
        return res.status(400).json({
          error: `Unsupported file type: ${file.mimetype}. Allowed: PNG, JPEG, WebP, GIF`,
          success: false,
        })
      }
      const result = await setChallengeBanner(user, req.params.id, file.buffer)
      if (!result.ok) {
        return result.reason === 'not_found'
          ? res.status(404).json({ error: 'Challenge not found', success: false })
          : res.status(400).json({ error: 'Could not process image', success: false })
      }
      res.json({ challenge: await presented(user, result.record), success: true })
    },
  )

  router.delete<{ id: string }, ChallengeResponse>('/:id/banner', authMiddleware, async (req, res) => {
    const user = req.user!
    if (!(await getChallengeById(user, req.params.id))) {
      return res.status(404).json({ error: 'Challenge not found', success: false })
    }
    await deleteChallengeBanner(user, req.params.id)
    const record = await getChallengeById(user, req.params.id)
    if (!record) return res.status(404).json({ error: 'Challenge not found', success: false })
    res.json({ challenge: await presented(user, record), success: true })
  })

  router.get<{ id: string }, ChallengeStandingsResponse, unknown, ChallengeStandingsQuery>(
    '/:id/standings',
    authMiddleware,
    validateQuery(challengeStandingsQuerySchema),
    async (req, res) => {
      const standings = await getHostedChallengeStandings(req.user!, req.params.id, {
        refresh: req.query.refresh,
      })
      if (!standings) return res.status(404).json({ error: 'Challenge not found', success: false })
      res.json({ ...standings, success: true })
    },
  )

  router.get<{ id: string }, BaseResponse | ChallengeMembersResponse>(
    '/:id/members',
    authMiddleware,
    async (req, res) => {
      const members = await getHostedChallengeMembers(req.user!, req.params.id)
      if (!members) return res.status(404).json({ error: 'Challenge not found', success: false })
      res.json({ members, success: true })
    },
  )

  router.delete<{ id: string; memberId: string }, ChallengeResponse>(
    '/:id/members/:memberId',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      const removed = await removeChallengeMember(user, req.params.id, req.params.memberId)
      if (!removed) return res.status(404).json({ error: 'Member not found', success: false })
      res.json({ success: true })
    },
  )

  // Participations: challenges this user joined.

  router.get<Record<string, never>, ChallengeParticipationsResponse>(
    '/participations/mine',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      const [records, announced] = await Promise.all([
        listParticipationsFresh(user, { webHost }),
        announcedChallengeUrls(user),
      ])
      res.json({ participations: records.map((p) => serializeParticipation(p, announced)), success: true })
    },
  )

  router.post<Record<string, never>, ChallengeParticipationResponse, JoinChallengeBody>(
    '/join',
    authMiddleware,
    validateBody(joinChallengeBodySchema),
    async (req, res) => {
      const user = req.user!
      try {
        const participation = await joinChallenge({
          apiBaseUrl,
          challengeUrl: req.body.challenge_url,
          user,
          webHost,
        })
        await switchChallengeUpdates(user, participation, req.body.announce_updates)
        await thread.remote?.afterJoin(user, participation)
        res.json({
          participation: serializeParticipation(participation, await announcedChallengeUrls(user)),
          success: true,
        })
      } catch (error) {
        if (error instanceof JoinChallengeError) {
          return res.status(joinErrorStatus(error)).json({ error: error.message, success: false })
        }
        throw error
      }
    },
  )

  router.get<{ id: string }, JoinedChallengeResponse>(
    '/participations/:id',
    authMiddleware,
    async (req, res) => {
      const result = await getJoinedChallenge(joined, req.user!, req.params.id, { webHost })
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json(result.response)
    },
  )

  router.patch<{ id: string }, ChallengeParticipationResponse, UpdateChallengeParticipationBody>(
    '/participations/:id',
    authMiddleware,
    validateBody(updateChallengeParticipationBodySchema),
    async (req, res) => {
      const participation = await setParticipationUpdates(req.user!, req.params.id, req.body.announce_updates)
      if (!participation) return res.status(404).json({ error: 'Participation not found', success: false })
      res.json({ participation, success: true })
    },
  )

  router.delete<{ id: string }, ChallengeParticipationResponse>(
    '/participations/:id',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      const deleted = await leaveChallenge(user, req.params.id, { apiBaseUrl, webHost })
      if (!deleted) return res.status(404).json({ error: 'Participation not found', success: false })
      res.json({ success: true })
    },
  )

  return router
}
