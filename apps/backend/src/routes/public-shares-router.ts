/**
 * Handles `/public/:username/...` for shared dashboards, challenges and shared
 * exercises. Never uses `req.user`; targets the owner's database directly by
 * username (validated against the same rules as signup). Dashboards and
 * exercises return sanitized, server-resolved data; challenges expose their
 * spec (so other instances can join), a public member list, and aggregated
 * standings. Member data-endpoint URLs are host-only secrets and never appear
 * in any public response.
 */
import {
  type BaseResponse,
  type ChallengeDataResponse,
  type ChallengeStandingsResponse,
  type PublicChallengeResponse,
  type PublicDashboardQuery,
  publicDashboardQuerySchema,
  type PublicProfileResponse,
  type PublicSharedDashboardResponse,
  type PublicSharedExerciseResponse,
  type QuantChallengeListQuery,
  quantChallengeListQuerySchema,
  registerChallengeMemberBodySchema,
} from '@aurboda/api-spec'

import type { ChallengeMemberRecord, SharedDashboardRecord } from '../db/index.ts'

import { isValidUsername } from '../api/auth-routes.ts'
import {
  countPublicFeedPosts,
  getActivityTypeDefinition,
  getChallengeBySlug,
  getChallengeMemberByIdentity,
  getPublicSharedDashboardBySlug,
  getSharedExerciseBySlug,
  getUserSettings,
  isMissingDatabase,
  listChallengeMembers,
  listPublicChallenges,
  listPublicSharedDashboards,
  listPublicSharedExercises,
  upsertChallengeMember,
} from '../db/index.ts'
import { toPublicChallengeListItem } from '../services/challenge-discovery.ts'
import {
  fetchMemberData,
  MAX_CHALLENGE_MEMBERS,
  sameEndpointOwner,
} from '../services/challenge-federation.ts'
import { notifyChallengeJoined } from '../services/challenge-notifications.ts'
import { scoringsKnownTo } from '../services/challenge-quantpub.ts'
import { echoMismatchMessage, memberEchoMatches } from '../services/challenge-spec.ts'
import { sanitizeConfig } from '../services/dashboard-config.ts'
import { publicPeriodFor } from '../services/period-lock.ts'
import { PeriodError } from '../services/periods.ts'
import { publicChallengeStandings, toPublicChallenge } from '../services/public-challenge.ts'
import { getUserTimezone } from '../services/settings.ts'
import { buildProfileUrl, buildShareUrl } from '../services/share-urls.ts'
import { resolveDashboardView } from '../services/shared-dashboard-data.ts'
import { resolveSharedExerciseData } from '../services/shared-exercise-data.ts'
import { type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

/** What a visitor needs to know to step between periods; nothing on a rolling dashboard. */
const publicLockFields = (
  dashboard: Pick<SharedDashboardRecord, 'config' | 'period_from' | 'period_lock'>,
): Pick<PublicSharedDashboardResponse, 'period_from' | 'period_lock'> => {
  if (!dashboard.config.period) return {}
  if (dashboard.period_lock !== 'browsable' || dashboard.period_from === null) {
    return { period_lock: dashboard.period_lock }
  }
  return { period_from: dashboard.period_from, period_lock: dashboard.period_lock }
}

/** `join_token` is public, so it cannot prove who claims an identity that is already a member. */
const reRegistrationRefusal = (
  existing: Pick<ChallengeMemberRecord, 'data_endpoint_url' | 'kind'>,
  dataEndpointUrl: string,
): string | null => {
  if (existing.kind === 'local') return 'That identity is already a local member'
  return sameEndpointOwner(existing.data_endpoint_url, dataEndpointUrl)
    ? null
    : 'That identity is already registered with another endpoint'
}

export const createPublicSharesRouter = (webHost: string): TypedRouter => {
  const router = typedRouter()

  router.get<{ username: string }, PublicProfileResponse, unknown, QuantChallengeListQuery>(
    '/public/:username/dashboards',
    validateQuery(quantChallengeListQuerySchema),
    async (req, res) => {
      const { username } = req.params
      if (!isValidUsername(username)) {
        return res.status(404).json({ error: 'Profile not found', success: false })
      }
      try {
        const [dashboards, challenges, exercises, articleCount, settings] = await Promise.all([
          listPublicSharedDashboards(username),
          listPublicChallenges(username),
          listPublicSharedExercises(username),
          countPublicFeedPosts(username, 'article'),
          getUserSettings(username),
        ])
        const known = scoringsKnownTo(req.query.scoring)
        const listItem = (r: { name: string; slug: string }) => ({
          name: r.name,
          share_url: buildShareUrl(webHost, username, r.slug),
          slug: r.slug,
        })
        res.setHeader('Cache-Control', 'public, max-age=60')
        res.json({
          challenges: challenges
            .filter((c) => known(c.spec))
            .map((c) => toPublicChallengeListItem(c, webHost, username)),
          dashboards: dashboards.map(listItem),
          display_name: settings?.display_name || null,
          exercises: exercises.map(listItem),
          has_articles: articleCount > 0,
          profile_url: buildProfileUrl(webHost, username),
          success: true,
          username,
        })
      } catch (error) {
        if (isMissingDatabase(error)) {
          return res.status(404).json({ error: 'Profile not found', success: false })
        }
        throw error
      }
    },
  )

  // Standings for a challenge (aggregated by the host). Slug-gated.
  router.get<{ username: string; slug: string }, ChallengeStandingsResponse>(
    '/public/:username/:slug/standings',
    async (req, res) => {
      const { slug, username } = req.params
      if (!isValidUsername(username)) {
        return res.status(404).json({ error: 'Challenge not found', success: false })
      }
      try {
        const challenge = await getChallengeBySlug(username, slug)
        if (!challenge) return res.status(404).json({ error: 'Challenge not found', success: false })
        // No `refresh` here: this endpoint is unauthenticated, so honoring it would
        // let anyone force N parallel outbound fetches. The TTL cache still keeps
        // standings reasonably fresh; the owner can force-refresh via the authed route.
        const standings = await publicChallengeStandings(username, challenge)
        res.setHeader('Cache-Control', 'public, max-age=60')
        res.json({ ...standings, success: true })
      } catch (error) {
        if (isMissingDatabase(error)) {
          return res.status(404).json({ error: 'Challenge not found', success: false })
        }
        throw error
      }
    },
  )

  // Register-back: a joining instance adds itself as a remote member.
  router.post<{ username: string; slug: string }, BaseResponse>(
    '/public/:username/:slug/members',
    validateBody(registerChallengeMemberBodySchema),
    async (req, res) => {
      const { slug, username } = req.params
      if (!isValidUsername(username)) {
        return res.status(404).json({ error: 'Challenge not found', success: false })
      }
      try {
        const challenge = await getChallengeBySlug(username, slug)
        if (!challenge) return res.status(404).json({ error: 'Challenge not found', success: false })
        if (req.body.join_token !== challenge.join_token) {
          return res.status(403).json({ error: 'Invalid join token', success: false })
        }
        if (challenge.end_ts.getTime() <= Date.now()) {
          return res.status(409).json({ error: 'Challenge is closed', success: false })
        }
        const existing = await getChallengeMemberByIdentity(
          username,
          challenge.id,
          req.body.identity_base_url,
        )
        const refusal = existing && reRegistrationRefusal(existing, req.body.data_endpoint_url)
        if (refusal) return res.status(409).json({ error: refusal, success: false })
        // Bound unauthenticated member growth (re-registering an existing member is fine).
        if (!existing) {
          const members = await listChallengeMembers(username, challenge.id)
          if (members.length >= MAX_CHALLENGE_MEMBERS) {
            return res.status(409).json({ error: 'Challenge is full', success: false })
          }
        }
        // Probe the member's data endpoint before accepting them (SSRF-guarded).
        let memberData: ChallengeDataResponse
        try {
          memberData = await fetchMemberData(req.body.data_endpoint_url, challenge)
        } catch {
          return res.status(400).json({ error: 'Member data endpoint unreachable', success: false })
        }
        // An instance too old to know the measure would score plain duration under its name.
        if (!memberEchoMatches(challenge.spec, memberData)) {
          return res.status(409).json({
            error: echoMismatchMessage(challenge.spec, memberData),
            success: false,
          })
        }
        const member = await upsertChallengeMember(username, challenge.id, {
          data_endpoint_url: req.body.data_endpoint_url,
          display_name: req.body.display_name,
          identity_base_url: req.body.identity_base_url,
          kind: 'remote',
        })
        if (!existing) await notifyChallengeJoined()(username, challenge, member)
        res.json({ success: true })
      } catch (error) {
        if (isMissingDatabase(error)) {
          return res.status(404).json({ error: 'Challenge not found', success: false })
        }
        throw error
      }
    },
  )

  // One slug namespace: a shared dashboard, then a challenge, then a shared exercise.
  router.get<
    { username: string; slug: string },
    PublicSharedDashboardResponse | PublicChallengeResponse | PublicSharedExerciseResponse,
    unknown,
    PublicDashboardQuery
  >('/public/:username/:slug', validateQuery(publicDashboardQuerySchema), async (req, res) => {
    const { slug, username } = req.params
    if (!isValidUsername(username)) {
      return res.status(404).json({ error: 'Not found', success: false })
    }
    try {
      const dashboard = await getPublicSharedDashboardBySlug(username, slug)
      if (dashboard) {
        const period = dashboard.config.period
          ? publicPeriodFor(dashboard, req.query.period, new Date(), await getUserTimezone(username))
          : undefined
        const view = await resolveDashboardView(username, dashboard.config, period)
        res.setHeader('Cache-Control', 'public, max-age=60')
        return res.json({
          config: sanitizeConfig(dashboard.config),
          name: dashboard.name,
          ...publicLockFields(dashboard),
          profile_url: buildProfileUrl(webHost, username),
          share_url: buildShareUrl(webHost, username, dashboard.slug),
          success: true,
          type: 'dashboard',
          widget_data: view.widget_data,
          ...(view.period ? { period: view.period, window: view.window } : {}),
        })
      }

      const challenge = await getChallengeBySlug(username, slug)
      if (challenge) {
        const members = await listChallengeMembers(username, challenge.id)
        res.setHeader('Cache-Control', 'public, max-age=60')
        return res.json({
          challenge: toPublicChallenge(challenge, members, webHost, username),
          success: true,
          type: 'challenge',
        })
      }

      const exercise = await getSharedExerciseBySlug(username, slug)
      if (exercise) {
        const [definition, data] = await Promise.all([
          getActivityTypeDefinition(username, exercise.activity_type),
          resolveSharedExerciseData(username, exercise),
        ])
        res.setHeader('Cache-Control', 'public, max-age=60')
        return res.json({
          activity_type: exercise.activity_type,
          activity_type_name: definition?.display_name ?? exercise.activity_type,
          data,
          field: exercise.field,
          name: exercise.name,
          profile_url: buildProfileUrl(webHost, username),
          share_url: buildShareUrl(webHost, username, exercise.slug),
          success: true,
          type: 'exercise',
          value: exercise.value,
        })
      }

      return res.status(404).json({ error: 'Not found', success: false })
    } catch (error) {
      if (isMissingDatabase(error)) {
        return res.status(404).json({ error: 'Not found', success: false })
      }
      if (error instanceof PeriodError) return res.status(400).json({ error: error.message, success: false })
      throw error
    }
  })

  return router
}
