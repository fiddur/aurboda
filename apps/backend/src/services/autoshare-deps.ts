/**
 * The production wiring behind `evaluateAutoshareWindow` / `previewAutoshareRule`
 * (#903): merge-group resolution via the same `getOverlappingActivities` +
 * `expandFeedActivityWindow` a manual share of a merged activity uses, the
 * shared-scalar distance source, and post creation through the ordinary
 * `createFeedPostUnlessSuppressed` (stamped with the rule id — the "via rule" marker and the
 * dedupe record). Delivery is injected from `api.ts` (the same `FeedDeliver.
 * created` fan-out a manual share fires).
 */
import { feedPostMessageMaxLength } from '@aurboda/api-spec'

import type { Activity, AutoshareCandidate, AutoshareRuleRecord, FeedPostRecord, Note } from '../db/index.ts'
import type { SkipAutoshareDeps } from './autoshare-skip.ts'
import type { AutoshareDeps } from './autoshare.ts'
import type { Notifier } from './notifications.ts'

import {
  createFeedPostUnlessSuppressed,
  getActivityById,
  getActivityIngestTimes,
  getEnabledAutoshareRules,
  getNotesByEntityIds,
  getOverlappingActivities,
  insertAutoshareSuppressions,
  listAutoshareCandidates,
  listAutoshareSuppressedIds,
  listFeedPostIdsByActivityIds,
} from '../db/index.ts'
import {
  activityLabel,
  autosharePendingDedupeKey,
  pendingAutoshareNotification,
  pendingAutoshareRevision,
  sharedAutoshareRevision,
  skippedAutoshareRevision,
} from './autoshare-notifications.ts'
import { getAutoshareGroupIds } from './autoshare-pending.ts'
import { expandFeedActivityWindow } from './feed.ts'
import { activityKindTag, autoPostTags, computePostTags, type FeedTagSettings } from './post-tags.ts'
import { queryMetricsBucketed } from './queries/index.ts'
import { getSettings } from './settings.ts'

/** A merge-group member: the evaluator's candidate shape plus the full row it was read from. */
export interface AutoshareGroupMember extends AutoshareCandidate {
  activity: Activity
}

/** Map a full activity row (+ known ingest times) to a group member. */
const toMember = (
  activity: Activity,
  fallback: AutoshareCandidate,
  ingestTimes: Record<string, Date>,
): AutoshareGroupMember => ({
  activity,
  activity_type: activity.activity_type,
  created_at: (activity.id != null ? ingestTimes[activity.id] : undefined) ?? fallback.created_at,
  data: activity.data ?? null,
  detail_pending: activity.data?.garmin_activity_id != null && activity.data.detail_synced !== true,
  end_time: activity.end_time ?? fallback.end_time,
  id: activity.id ?? fallback.id,
  superseded_by: activity.superseded_by ?? null,
  source: activity.source ?? null,
  start_time: activity.start_time,
  title: activity.title ?? null,
})

/** The candidate's merge group, earliest-start first; empty when it was deleted since listing. */
export const getAutoshareGroup = async (
  user: string,
  candidate: AutoshareCandidate,
): Promise<AutoshareGroupMember[]> => {
  const activity = await getActivityById(user, candidate.id)
  if (activity == null) return []
  const group = await getOverlappingActivities(user, activity)
  const members = group.length > 0 ? group : [activity]
  const ids = members.map((member) => member.id).filter((id): id is string => id != null)
  const ingestTimes = await getActivityIngestTimes(user, ids)
  return members.map((member) => toMember(member, candidate, ingestTimes))
}

export const autoshareSkipDeps: SkipAutoshareDeps = {
  getGroupIds: (user, activityId) => getAutoshareGroupIds(user, activityId),
  insertSuppressions: (user, ids) => insertAutoshareSuppressions(user, ids),
  postIdsForActivities: (user, ids) => listFeedPostIdsByActivityIds(user, ids),
}

/** Total distance (meters) over a window from the `distance` metric, or undefined when none. */
const windowDistanceMeters = async (user: string, start: Date, end: Date): Promise<number | undefined> => {
  const seconds = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 1000))
  const result = await queryMetricsBucketed(user, ['distance'], start, end, `${seconds}s`, {})
  let sum = 0
  let any = false
  for (const bucket of result.buckets) {
    const value = bucket.metrics.distance?.sum
    if (value != null) {
      sum += value
      any = true
    }
  }
  return any ? sum : undefined
}

/** An auto-created post's tags: the rule's tags (or the owner's defaults), the type tag per settings, typed ones. */
export const autoshareTags = (
  settings: FeedTagSettings | null,
  activityType: string,
  rule: Pick<AutoshareRuleRecord, 'message' | 'tags'>,
): string[] =>
  computePostTags({
    auto: autoPostTags(settings, activityKindTag(activityType), rule.tags),
    texts: [rule.message],
  })

/**
 * The group's description as the activity page shows it: its members' user-typed notes (no
 * `source`), each once, oldest first.
 */
export const groupDescription = (notesByActivity: Map<string, Note[]>, ids: string[]): string | undefined => {
  const notes = new Map<string, Note>()
  for (const id of ids) {
    for (const note of notesByActivity.get(id) ?? []) {
      if (note.source == null && note.content.trim() !== '') notes.set(note.id, note)
    }
  }
  if (notes.size === 0) return undefined
  return [...notes.values()]
    .toSorted((a, b) => a.created_at.getTime() - b.created_at.getTime())
    .map((note) => note.content.trim())
    .join('\n')
}

/**
 * An auto-created post's message: the activity's description, then the rule's fixed message. A
 * description too long for a post is cut, keeping the rule's message whole, so the stored post
 * still passes `update_feed_post`'s validation.
 */
export const autoshareMessage = (
  description: string | undefined,
  ruleMessage: string | null | undefined,
): string | null => {
  const tail = ruleMessage?.trim() ?? ''
  const separator = tail === '' ? '' : '\n\n'
  const room = feedPostMessageMaxLength - tail.length - separator.length
  let head = description?.trim() ?? ''
  if (head.length > room) head = room > 1 ? `${head.slice(0, room - 1).trimEnd()}…` : ''
  if (head === '') return tail === '' ? null : tail
  return `${head}${separator}${tail}`
}

export type AutoshareNotifier = Pick<Notifier, 'raise' | 'reviseBestEffort' | 'reviseOpen'>

/**
 * Build the production `AutoshareDeps`; `deliverCreated` is `FeedDeliver.created` from `api.ts`,
 * and the notifier raises and revises the pending-share notification (the evaluation
 * swallows a failure of either).
 */
export const createAutoshareDeps = (
  deliverCreated: (user: string, post: FeedPostRecord, activity: Activity) => void,
  notifier: AutoshareNotifier,
): AutoshareDeps<AutoshareGroupMember> => ({
  announce: async (user, anchor, rule, info, group) => {
    const input = { anchor, rule, ...info, now: new Date() }
    // A group whose anchor changed (an earlier-starting member arrived) keeps the announcement
    // raised under the former anchor's key, brought up to date, instead of getting a second one.
    const formerKeys = group
      .filter((member) => member.id !== anchor.id)
      .map((m) => autosharePendingDedupeKey(m.id))
    const revised = await notifier.reviseOpen(user, formerKeys, pendingAutoshareRevision(input))
    if (revised.length > 0) return false
    return (await notifier.raise(user, pendingAutoshareNotification(input))) != null
  },
  createPost: async (user, anchor, rule, groupIds) => {
    const description = groupDescription(await getNotesByEntityIds(user, 'activity', groupIds), groupIds)
    const message = autoshareMessage(description, rule.message)
    return createFeedPostUnlessSuppressed(
      user,
      {
        activity_id: anchor.id,
        autoshare_rule_id: rule.id,
        include_chart: rule.include_chart,
        include_exercise_trends: rule.include_exercise_trends,
        include_exercises: rule.include_exercises,
        include_map: rule.include_map,
        included_metrics: rule.included_metrics,
        message,
        series_metrics: rule.series_metrics,
        tags: autoshareTags(await getSettings(user).catch(() => null), anchor.activity_type, {
          message,
          tags: rule.tags,
        }),
        visibility: rule.visibility,
      },
      groupIds,
    )
  },
  distanceMeters: windowDistanceMeters,
  getEnabledRules: getEnabledAutoshareRules,
  getGroup: getAutoshareGroup,
  listCandidates: listAutoshareCandidates,
  suppressedActivityIds: listAutoshareSuppressedIds,
  onCreated: (user, post, anchor) => deliverCreated(user, post, anchor.activity),
  postIdsForActivities: listFeedPostIdsByActivityIds,
  resolveWindow: (user, anchor) => expandFeedActivityWindow(user, anchor.activity),
  shared: async (user, post, group) => {
    const anchor = group[0]
    if (anchor == null) return
    const revision = sharedAutoshareRevision({
      activity_label: activityLabel(anchor.activity_type),
      post_id: post.id,
      username: user,
    })
    await Promise.all(
      group.map((member) =>
        notifier.reviseBestEffort(user, autosharePendingDedupeKey(member.id), { ...revision, actions: [] }),
      ),
    )
  },
  withdrawn: async (user, group) => {
    const anchor = group[0]
    if (anchor == null) return
    await notifier.reviseOpen(
      user,
      group.map((member) => autosharePendingDedupeKey(member.id)),
      {
        ...skippedAutoshareRevision(activityLabel(anchor.activity_type)),
        actions: [],
        release_dedupe_key: true,
      },
    )
  },
})
