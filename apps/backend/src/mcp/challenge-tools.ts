/** Mirrors the REST `/challenges` capability. */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import {
  challengeCommentBodySchema,
  challengePostFollowBodySchema,
  type ChallengeListKind,
  challengeThreadHideBodySchema,
  challengeThreadQuerySchema,
  type ChallengeView,
  createChallengeBodySchema,
  getChallengeToolSchema,
  joinChallengeBodySchema,
  listChallengesToolSchema,
  updateChallengeToolSchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import type { ChallengeRecord } from '../db/index.ts'
import type { FeedDeliver } from '../routes/feed-router.ts'
import type { DiscoverChallenges } from '../services/challenge-discovery.ts'

import {
  createChallenge,
  deleteChallengeBanner,
  getChallengeById,
  listChallenges,
  removeChallengeMember,
  upsertChallengeMember,
} from '../db/index.ts'
import { bannerUrlFor } from '../services/challenge-banner.ts'
import { challengeCardError } from '../services/challenge-card-check.ts'
import { joinChallenge, leaveChallenge, previewChallenge } from '../services/challenge-federation.ts'
import { listParticipationsFresh } from '../services/challenge-participation-sync.ts'
import { announcementPending } from '../services/challenge-results.ts'
import { getOwnChallengeTests } from '../services/challenge-scorecard.ts'
import {
  announcesUpdates,
  serializeParticipation,
  specToApi,
  toSpecFields,
} from '../services/challenge-spec.ts'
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
  setParticipationUpdates,
  switchChallengeUpdates,
} from '../services/challenge-updates-switch.ts'
import { getHostedChallengeMembers, getHostedChallengeStandings } from '../services/hosted-challenge.ts'
import {
  createJoinedChallengeDeps,
  getJoinedChallenge,
  type JoinedChallengeDeps,
} from '../services/joined-challenge.ts'
import { buildProfileUrl, buildShareUrl } from '../services/share-urls.ts'
import { isPublicToVisibility, visibilityToIsPublic } from '../services/visibility.ts'
import { errorResponse, jsonResponse, type McpServer, parameterError, untakenParameters } from './helpers.ts'
import { toolErrorMessage } from './tool-errors.ts'

const serialize = (
  record: ChallengeRecord,
  webHost: string | undefined,
  user: string,
  announced: ReadonlySet<string>,
) => ({
  announce_updates:
    webHost !== undefined &&
    announcesUpdates(record.spec, hostedChallengeUrl(webHost, user, record.slug), announced),
  announce_winner: record.announce_winner,
  announcement_pending: announcementPending(record, new Date()),
  banner_url: webHost ? bannerUrlFor(record, webHost, user) : undefined,
  created_at: record.created_at.toISOString(),
  end_ts: record.end_ts.toISOString(),
  id: record.id,
  name: record.name,
  result_published_at: record.result_published_at?.toISOString() ?? null,
  share_url: webHost ? buildShareUrl(webHost, user, record.slug) : undefined,
  slug: record.slug,
  spec: specToApi(record.spec),
  start_ts: record.start_ts.toISOString(),
  timezone: record.timezone,
  visibility: isPublicToVisibility(record.is_public),
})

const NO_FEDERATION = 'Federation is not configured on this server'

export const registerChallengeTools = (
  server: McpServer,
  user: string,
  deps: {
    webHost?: string
    apiBaseUrl?: string
    discoverChallenges?: DiscoverChallenges
    deliver?: FeedDeliver
    isAdmin?: (user: string) => Promise<boolean>
    /** Told when only the admin's say let a call through. */
    onAdminUse?: () => void
    threadFederation?: ThreadFederation
    joined?: JoinedChallengeDeps
  },
) => {
  const thread = deps.webHost
    ? createThreadDeps({ deliver: deps.deliver, webHost: deps.webHost, ...deps.threadFederation })
    : null
  const adminActs = async () => {
    const acts = (await deps.isAdmin?.(user)) ?? false
    if (acts) deps.onAdminUse?.()
    return acts
  }
  const setHidden = async (challenge_url: string, entry_id: string, hidden: boolean) => {
    if (!thread) return errorResponse(NO_FEDERATION)
    const result = await setChallengeThreadEntryHidden(
      thread,
      user,
      adminActs,
      challenge_url,
      entry_id,
      hidden,
    )
    return result.ok ? jsonResponse(result.entry) : errorResponse(result.error)
  }

  const present = async (record: ChallengeRecord) =>
    serialize(record, deps.webHost, user, await announcedChallengeUrls(user))
  const switchHostUpdates = async ({ slug, spec }: ChallengeRecord, announceUpdates: boolean | undefined) => {
    if (!deps.webHost) return
    const challenge_url = hostedChallengeUrl(deps.webHost, user, slug)
    await switchChallengeUpdates(user, { challenge_url, spec }, announceUpdates)
  }

  const challengesOf: Record<ChallengeListKind, () => Promise<CallToolResult>> = {
    hosted: async () => {
      const [records, announced] = await Promise.all([listChallenges(user), announcedChallengeUrls(user)])
      return jsonResponse(records.map((record) => serialize(record, deps.webHost, user, announced)))
    },
    joined: async () => {
      if (!deps.webHost) return errorResponse(NO_FEDERATION)
      const [records, announced] = await Promise.all([
        listParticipationsFresh(user, { webHost: deps.webHost }),
        announcedChallengeUrls(user),
      ])
      return jsonResponse(records.map((record) => serializeParticipation(record, announced)))
    },
    open: async () =>
      deps.discoverChallenges
        ? jsonResponse(await deps.discoverChallenges(user))
        : errorResponse(NO_FEDERATION),
  }

  server.tool(
    'list_challenges',
    `List challenges (federated competitions on a metric, an activity type or the tests of a fitness scorecard over a date span): those you host, those you joined, or open ones hosted by people you follow.
- hosted (default): those you host.
- joined: those you joined, on this or another Aurboda instance: name, host, window and spec. A challenge hosted on this instance shows its current name, window and scoring; one hosted elsewhere refreshes its name from the host every few hours.
- open: ongoing or upcoming public challenges hosted by people you follow, on this or any Aurboda instance, that you have not joined, as \`challenges\` (ongoing first, soonest to end), with how many servers did not answer in \`peers_unreachable\`. Join one with join_challenge and its share_url.`,
    { ...listChallengesToolSchema.shape },
    async ({ kind = 'hosted' }) => challengesOf[kind](),
  )

  const hostedChallenge = async (id: string, view: ChallengeView, refresh?: boolean) => {
    if (view === 'standings') return getHostedChallengeStandings(user, id, { refresh })
    if (view === 'members') return getHostedChallengeMembers(user, id)
    const record = await getChallengeById(user, id)
    return record && present(record)
  }

  const joinedChallenge = async (participationId: string) => {
    if (!deps.webHost) return errorResponse(NO_FEDERATION)
    const result = await getJoinedChallenge(
      deps.joined ?? createJoinedChallengeDeps(),
      user,
      participationId,
      { webHost: deps.webHost },
    )
    return result.ok ? jsonResponse(result.response) : errorResponse(result.error)
  }

  const challengeAt = async (challengeUrl: string) => {
    if (!deps.webHost) return errorResponse(NO_FEDERATION)
    try {
      return jsonResponse(await previewChallenge({ challengeUrl, webHost: deps.webHost }))
    } catch (error) {
      return errorResponse(toolErrorMessage('get_challenge', error, 'Failed to read the challenge'))
    }
  }

  const ownTestsAt = async (challengeUrl: string) => {
    if (!deps.webHost) return errorResponse(NO_FEDERATION)
    const result = await getOwnChallengeTests({ challengeUrl, now: new Date(), user, webHost: deps.webHost })
    return result.ok ? jsonResponse({ areas: result.areas }) : errorResponse(result.error)
  }

  server.tool(
    'get_challenge',
    `Get one challenge: one you host (with its standings or members), one you joined, or any by its URL without joining it. Give exactly one of id, participation_id and challenge_url.
- id, view challenge (default): name, spec, date range, visibility, share URL and banner.
- id, view standings: each member's series per bucket and score (the cumulative total, the best bucket for a max challenge, the improvement in percent for pct_change, or the points gained for change, with the start value in baseline and the value now in current; a null baseline is no result yet, ranked last; breakdown has the points per test or muscle group), with the bucket size the series were aggregated with. Remote members come from a cache of up to five minutes, flagged stale when the last fetch failed; refresh fetches every one of them again.
- id, view members: the members on this and other instances: id, display name, profile URL and whether they are active or withdrew. Remove one with remove_challenge_member.
- participation_id: your participation, the host's page URL and, when the host can be read, the challenge and its standings as the host's page shows them.
- challenge_url: name, host, window and what it counts, as join_challenge would join it. Works for challenges on this or another Aurboda instance.
- challenge_url, view own_tests: your own results on the tests of an assessment challenge (one on a scorecard) you host or have joined: value, points at the start and now, what is missing and what has expired. Only you are shown them.`,
    { ...getChallengeToolSchema.shape },
    async ({ challenge_url, id, participation_id, refresh, view }) => {
      const chosen = Object.entries({ challenge_url, id, participation_id }).filter(
        ([, value]) => value !== undefined,
      )
      if (chosen.length !== 1) {
        return errorResponse('Give exactly one of id, participation_id and challenge_url.')
      }
      if (id === undefined) {
        const ownTests = challenge_url !== undefined && view === 'own_tests'
        const untaken = untakenParameters(chosen[0]![0], { refresh, view }, ownTests ? ['view'] : [])
        if (untaken) return errorResponse(untaken)
        if (ownTests) return ownTestsAt(challenge_url)
        return participation_id === undefined
          ? challengeAt(challenge_url!)
          : joinedChallenge(participation_id)
      }
      const shown = view ?? 'challenge'
      if (shown === 'own_tests') return errorResponse('view "own_tests" is taken only with challenge_url.')
      const untaken = untakenParameters(
        `view "${shown}"`,
        { refresh },
        shown === 'standings' ? ['refresh'] : [],
      )
      if (untaken) return errorResponse(untaken)
      const answer = await hostedChallenge(id, shown, refresh)
      return answer ? jsonResponse(answer) : errorResponse('Challenge not found')
    },
  )

  server.tool(
    'remove_challenge_member',
    'Remove a member from a challenge you host, by the member id from get_challenge (view members).',
    {
      id: z.string().uuid().describe('Challenge ID'),
      member_id: z.string().uuid().describe('Member ID'),
    },
    async ({ id, member_id }) => {
      const removed = await removeChallengeMember(user, id, member_id)
      return removed ? jsonResponse({ id: member_id, removed: true }) : errorResponse('Member not found')
    },
  )

  server.tool(
    'create_challenge',
    'Create a challenge you host. You are automatically a member. Times are ISO 8601 instants; pick start_ts at the first day midnight and end_ts at the midnight after the last day (in the given timezone). For an activity type with list items (strength sets), spec.measure scores a measure of each session instead of its duration, and filter_field/filter_value take it over one exercise: most push-ups in a month is measure total_reps with aggregation sum, the most push-ups in one set is measure max_reps with aggregation max (the best bucket wins), both with filter_field sets.exercise and filter_value Push-ups. To let people of any level compete, aggregation pct_change with unit % scores each member by how much they improved, in percent of their own start value (from the 90 days before start_ts, else their first day in the challenge): on the metrics strength_score, strength_score_<group> and vo2_max, or on one exercise with measure e1rm, max_weight, max_time or max_reps and filter_field sets.exercise. For a fitness assessment give source_type scorecard, pattern scorecard, aggregation change, unit points and a scorecard (from get_scorecard or list_scorecard_templates): each member is scored by the points gained on its tests, whether or not they use that scorecard themselves. Its tests can not read a custom metric or an exercise given by name. With pct_change or change everyone who can open the challenge sees the start value and the current value of each member, the user included, and with a scorecard or strength_score the points on each test or muscle group, from which the results, and the height, bodyweight and sex a reference depends on, can be worked out: tell the user before you create one.',
    { ...createChallengeBodySchema.shape },
    async (params) => {
      const cardError = challengeCardError(params.spec)
      if (cardError) return errorResponse(cardError)
      const record = await createChallenge(user, {
        announce_winner: params.announce_winner,
        end_ts: new Date(params.end_ts),
        is_public: visibilityToIsPublic(params.visibility),
        name: params.name,
        spec: toSpecFields(params.spec),
        start_ts: new Date(params.start_ts),
        timezone: params.timezone,
      })
      if (deps.webHost) {
        await upsertChallengeMember(user, record.id, {
          display_name: user,
          identity_base_url: buildProfileUrl(deps.webHost, user),
          kind: 'local',
          local_user: user,
        })
      }
      await switchHostUpdates(record, params.announce_updates)
      return jsonResponse(await present(record))
    },
  )

  server.tool(
    'update_challenge',
    'Update a hosted challenge, by id (name, spec, date range, visibility, announce_winner, announce_updates), or your own part in one you joined, by participation_id (announce_updates only). Give exactly one of the two. Only provided fields change. The spec, dates and timezone are frozen once someone from another instance has joined: a different value is refused then, an unchanged one passes. announce_updates posts in the comment thread when you improve, in a challenge scored by improvement.',
    { ...updateChallengeToolSchema.shape },
    async ({ id, participation_id, ...body }) => {
      if (participation_id !== undefined) {
        const problem =
          id === undefined
            ? parameterError('participation_id', body, { needs: ['announce_updates'] })
            : 'Give id or participation_id, not both.'
        if (problem) return errorResponse(problem)
        const participation = await setParticipationUpdates(
          user,
          participation_id,
          body.announce_updates === true,
        )
        return participation ? jsonResponse(participation) : errorResponse('Participation not found')
      }
      if (id === undefined) return errorResponse('Give id (a challenge you host) or participation_id.')
      const cardError = body.spec ? challengeCardError(body.spec) : null
      if (cardError) return errorResponse(cardError)
      const result = await updateHostedChallenge(
        user,
        id,
        {
          announce_winner: body.announce_winner,
          end_ts: body.end_ts ? new Date(body.end_ts) : undefined,
          is_public: body.visibility === undefined ? undefined : visibilityToIsPublic(body.visibility),
          name: body.name,
          spec: body.spec ? toSpecFields(body.spec) : undefined,
          start_ts: body.start_ts ? new Date(body.start_ts) : undefined,
          timezone: body.timezone,
        },
        { webHost: deps.webHost },
      )
      if (result.status === 'not_found') return errorResponse('Challenge not found')
      if (result.status !== 'updated') return errorResponse(LOCKED_MESSAGES[result.status])
      await switchHostUpdates(result.record, body.announce_updates)
      return jsonResponse(await present(result.record))
    },
  )

  server.tool(
    'delete_challenge',
    'Delete a hosted challenge by ID (removes its members too).',
    { id: z.string().uuid().describe('Challenge ID') },
    async ({ id }) => {
      const existing = await getChallengeById(user, id)
      if (!existing) return errorResponse('Challenge not found')
      await deleteHostedChallenge(user, id, deps.webHost)
      return jsonResponse({ deleted: true, id })
    },
  )

  server.tool(
    'remove_challenge_banner',
    'Remove the banner image of a hosted challenge, bringing back the themed card. Returns the updated challenge. To set a banner, upload it to a URL from create_upload_url with target challenge_banner.',
    { id: z.string().uuid().describe('Challenge ID') },
    async ({ id }) => {
      if (!(await getChallengeById(user, id))) return errorResponse('Challenge not found')
      await deleteChallengeBanner(user, id)
      const record = await getChallengeById(user, id)
      if (!record) return errorResponse('Challenge not found')
      return jsonResponse(await present(record))
    },
  )

  server.tool(
    'join_challenge',
    'Join a challenge by its URL (e.g. https://aurboda.net/u/alice/abc123). Works for challenges on this or another Aurboda instance. It shares the values the challenge counts with everyone who can open it. One with aggregation pct_change also shares the start value, which can be up to 90 days older than the challenge, and on strength_score the points on each muscle group. One on a scorecard shares the points on each test at the start and now, from which the results, and the height, bodyweight and sex a reference depends on, can be worked out; a start result can be as old as the window_months of its test. Read the challenge with get_challenge first and tell the user, naming what the points of each test follow from (its source and its reference, which can depend on height, bodyweight or sex), whatever its name says. With announce_updates, in a challenge scored by improvement, your improvements are posted in its comment thread; ask the user first, as the others are notified.',
    { ...joinChallengeBodySchema.shape },
    async ({ announce_updates, challenge_url }) => {
      if (!deps.webHost || !deps.apiBaseUrl) {
        return errorResponse(NO_FEDERATION)
      }
      try {
        const participation = await joinChallenge({
          apiBaseUrl: deps.apiBaseUrl,
          challengeUrl: challenge_url,
          user,
          webHost: deps.webHost,
        })
        await switchChallengeUpdates(user, participation, announce_updates)
        await thread?.remote?.afterJoin(user, participation)
        return jsonResponse({ joined: true, name: participation.name })
      } catch (error) {
        return errorResponse(toolErrorMessage('join_challenge', error, 'Failed to join challenge'))
      }
    },
  )

  server.tool(
    'leave_challenge',
    'Leave a challenge you joined, by its participation id (from list_challenges, kind joined). On a challenge hosted on this instance you are removed from its members; a QuantPub host elsewhere is told, best effort.',
    { participation_id: z.string().uuid().describe('Participation ID') },
    async ({ participation_id }) => {
      if (!deps.webHost || !deps.apiBaseUrl) {
        return errorResponse(NO_FEDERATION)
      }
      const left = await leaveChallenge(user, participation_id, {
        apiBaseUrl: deps.apiBaseUrl,
        webHost: deps.webHost,
      })
      return left
        ? jsonResponse({ id: participation_id, left: true })
        : errorResponse('Participation not found')
    },
  )

  server.tool(
    'get_challenge_thread',
    'Read the comment thread of a challenge, by its page URL: one hosted on this instance, or one on another server that you joined (read from a copy pulled from the host at most five minutes ago). top-level entries (comments, share notes, the result post) newest first, 20 a page, each with its replies oldest first. Entries for `participants` show only to the host and members; hidden entries only to the host and admins. Your own entries carry `own_post_id` (edit or delete them with update_feed_post / delete_feed_post). For the host and members each top-level entry carries `following`: whether a reply under it notifies you (`challenge_reply`), by your own choice (set_challenge_post_follow), else because you wrote it or replied under it. `viewer` says your role and the audiences you may comment with. Pass `cursor` from `next_cursor` to page.',
    { ...challengeThreadQuerySchema.shape },
    async ({ challenge_url, cursor }) => {
      if (!thread) return errorResponse(NO_FEDERATION)
      const result = await readChallengeThread(
        thread,
        user,
        challenge_url,
        cursor,
        (await deps.isAdmin?.(user)) ?? false,
      )
      if (!result.ok) return errorResponse(result.error)
      const { ok: _ok, ...view } = result
      return jsonResponse(view)
    },
  )

  server.tool(
    'add_challenge_comment',
    "Comment in a challenge's thread (by its page URL: one hosted on this instance, or one on another server that you joined, where the comment is delivered to the host and the other members), or reply to an entry with `in_reply_to_id`. `audience` `participants` is read by the host and members only and is all an unlisted challenge takes; `public` is open to anyone signed in on a public challenge. A reply is never wider than the entry it answers. The comment is a feed post of yours: edit or delete it with update_feed_post / delete_feed_post (its audience cannot change). Returns the new entry.",
    { ...challengeCommentBodySchema.shape },
    async (body) => {
      if (!thread) return errorResponse(NO_FEDERATION)
      const result = await addChallengeComment(thread, user, body)
      return result.ok ? jsonResponse(result.entry) : errorResponse(result.error)
    },
  )

  server.tool(
    'set_challenge_post_follow',
    "Follow (`following` true) or stop following the replies under a top-level post of a challenge's thread (by the challenge's page URL: one hosted on this instance, or one on another server that you joined). A reply under a post you follow raises a `challenge_reply` notification; without a choice you follow the posts you wrote or replied under. The host and members only; a reply cannot be followed. Returns whether you now follow it.",
    {
      entry_id: z.string().uuid().describe('Top-level thread entry ID'),
      ...challengePostFollowBodySchema.shape,
    },
    async ({ challenge_url, entry_id, following }) => {
      if (!thread) return errorResponse(NO_FEDERATION)
      const result = await setChallengePostFollowing(thread, user, challenge_url, entry_id, following)
      return result.ok ? jsonResponse({ following: result.following }) : errorResponse(result.error)
    },
  )

  server.tool(
    'hide_challenge_comment',
    "Hide an entry of a challenge's thread from everyone but the host (a hidden top-level entry hides its replies too). The host of the challenge or an admin only, on the host's own server.",
    { entry_id: z.string().uuid().describe('Thread entry ID'), ...challengeThreadHideBodySchema.shape },
    async ({ challenge_url, entry_id }) => setHidden(challenge_url, entry_id, true),
  )

  server.tool(
    'unhide_challenge_comment',
    "Show a hidden entry of a challenge's thread again. The host of the challenge or an admin only, on the host's own server.",
    { entry_id: z.string().uuid().describe('Thread entry ID'), ...challengeThreadHideBodySchema.shape },
    async ({ challenge_url, entry_id }) => setHidden(challenge_url, entry_id, false),
  )
}
