/**
 * Pure merge logic for activities. Two passes:
 * 1. Cross-source merge — collapse near-simultaneous activities from different
 *    sync sources using priority-based winner selection.
 * 2. Same-type merge + generic exercise absorption.
 *
 * No database access; this module is straightforward to unit test.
 */
import type { DataSource } from '@aurboda/api-spec'

import { isDeepStrictEqual } from 'node:util'

import type { Activity, MergedActivity } from '../types.ts'

import { STAGE_TOTAL_KEYS } from '../../services/plausibility.ts'

/** Max start_time difference (ms) for cross-source merge eligibility. */
const CROSS_MERGE_THRESHOLD_MS = 120_000

/** Sources that track physical activities and are eligible for cross-source merge. */
export const CROSS_MERGE_SOURCES = new Set([
  'apple_health',
  'aurboda',
  'deduction-rule',
  'garmin',
  'google_fit',
  'google_health',
  'gravl',
  'health_connect',
  'manual',
  'oura',
  'polar',
  'sleep_as_android',
  'strava',
])

/** Display categories whose activities can cross-merge with each other. */
export const CROSS_MERGEABLE_CATEGORIES = new Set<string>(['exercise', 'meditation', 'wellness'])

/**
 * Higher number = higher priority when picking the cross-merge winner.
 * Ranking rationale (low → high):
 *   health_connect, google_fit, apple_health — generic aggregators; often duplicated by a specific source
 *   oura, google_health — activity detection is inferred from sensors, not explicit
 *   strava — explicit exercise entry, but usually downstream of Garmin
 *   garmin, polar, sleep_as_android — raw device data, richest metrics
 *   gravl — the user's own log of a strength session (sets), explicit like a manual entry
 *   deduction-rule / manual — explicit user intent
 *   aurboda — edited inside the app, most authoritative
 */
const SOURCE_PRIORITY: Record<string, number> = {
  health_connect: 1,
  google_fit: 1,
  apple_health: 1,
  oura: 2,
  google_health: 2,
  strava: 3,
  garmin: 4,
  polar: 4,
  sleep_as_android: 4,
  gravl: 5,
  'deduction-rule': 6,
  manual: 7,
  aurboda: 8,
}

export const getEffectivePriority = (a: Activity): number => {
  const base = SOURCE_PRIORITY[a.source] ?? 0
  const edited = a.data?._user_edited
  return edited ? base + 100 : base
}

// Simple union-find for grouping cross-merge candidates.
const ufFind = (parent: number[], i: number): number => {
  while (parent[i] !== i) {
    parent[i] = parent[parent[i]] // path compression
    i = parent[i]
  }
  return i
}

const ufUnion = (parent: number[], rank: number[], a: number, b: number) => {
  const ra = ufFind(parent, a)
  const rb = ufFind(parent, b)
  if (ra === rb) return
  if (rank[ra] < rank[rb]) {
    parent[ra] = rb
  } else if (rank[ra] > rank[rb]) {
    parent[rb] = ra
  } else {
    parent[rb] = ra
    rank[ra]++
  }
}

/**
 * The rows a merge input stands for: a cross-source group carries every member in
 * `source_ids`, and the same-type pass must keep them all or supersession loses the
 * members that are not the group's winner (an override's target, #1259).
 */
const memberIds = (a: MergedActivity): string[] => (a.source_ids ? [...a.source_ids] : a.id ? [a.id] : [])

/** True when one of the two is an aurboda override targeting the other or a member of its group. */
const isOverrideLinked = (a: MergedActivity, b: MergedActivity): boolean => {
  const targets = (x: MergedActivity, y: MergedActivity) =>
    memberIds(y).some((id) => x.override_target_ids?.includes(id) ?? false)
  return targets(a, b) || targets(b, a)
}

const isCrossMergePair = (a: Activity, b: Activity, categoryMap: Map<string, string>): boolean => {
  if (!CROSS_MERGE_SOURCES.has(b.source)) return false
  if (a.source === b.source) return false
  // Override link forces a cross-merge pair regardless of type/category — the
  // aurboda override carries the user's chosen type, which may match (notes-
  // only edit) or differ from the synced row.
  if (isOverrideLinked(a, b)) return true
  if (a.activity_type === b.activity_type) return false
  const catB = categoryMap.get(b.activity_type)
  return !!catB && CROSS_MERGEABLE_CATEGORIES.has(catB)
}

export const pickOverrideWinner = (members: Activity[]): Activity | undefined => {
  const groupIds = new Set(members.map((m) => m.id).filter((id): id is string => !!id))
  const overrides = members.filter(
    (m) => m.source === 'aurboda' && m.override_target_ids?.some((tid) => groupIds.has(tid)),
  )
  if (overrides.length === 0) return undefined
  if (overrides.length > 1) {
    console.warn(
      `merge: ${overrides.length} overrides in one group, picking earliest start_time. ids=${overrides.map((o) => o.id).join(',')}`,
    )
  }
  return overrides.reduce((acc, o) => (o.start_time < acc.start_time ? o : acc))
}

type ActivityData = NonNullable<Activity['data']>

const hasSets = (d: ActivityData | undefined): boolean => Array.isArray(d?.sets) && d.sets.length > 0

const garminSets = (d: ActivityData | undefined): boolean => hasSets(d) && d?.sets_source === 'garmin'

/**
 * `over` laid on `under`, except that `sets`, `sets_source` and `garmin_sets_origin` travel together
 * and sets imported from Garmin never replace sets logged elsewhere: a Garmin row and a Gravl row of
 * one session start in either order, and the user's log must win both ways.
 */
export const blendData = (under: ActivityData | undefined, over: ActivityData): ActivityData => {
  const from =
    hasSets(under) && garminSets(over) && !garminSets(under) ? under : 'sets' in over ? over : under
  const {
    garmin_sets_origin: _origin,
    sets: _sets,
    sets_source: _setsSource,
    ...rest
  } = { ...under, ...over }
  return {
    ...rest,
    ...(from && 'sets' in from ? { sets: from.sets } : {}),
    ...(from && 'sets_source' in from ? { sets_source: from.sets_source } : {}),
    ...(from && 'garmin_sets_origin' in from ? { garmin_sets_origin: from.garmin_sets_origin } : {}),
  }
}

/** A merge group's data, earliest start first, by the rule of {@link blendData}. */
export const blendGroupData = (members: Pick<Activity, 'data' | 'start_time'>[]): ActivityData =>
  members
    .toSorted((a, b) => a.start_time.getTime() - b.start_time.getTime())
    .reduce<ActivityData>((acc, a) => (a.data ? blendData(acc, a.data) : acc), {})

// eslint-disable-next-line complexity -- single-pass winner selection + field blending; splitting hurts readability
export const mergeGroupByPriority = (members: Activity[]): MergedActivity => {
  // An aurboda override row referencing any group member must win regardless
  // of computed priority — overrides are explicit user intent.
  const overrideWinner = pickOverrideWinner(members)
  const sorted = [...members].sort((a, b) => {
    if (overrideWinner) {
      if (a === overrideWinner) return -1
      if (b === overrideWinner) return 1
    }
    return (
      getEffectivePriority(b) - getEffectivePriority(a) || a.start_time.getTime() - b.start_time.getTime()
    )
  })

  const winner: MergedActivity = { ...sorted[0] }
  const sourceIds: string[] = []

  for (const member of sorted) {
    if (member.id) sourceIds.push(member.id)

    // Field blending below mirrors "two sources reporting the same physical
    // session" semantics — extend the time span, fill missing title from a
    // sibling, concat notes. That's wrong when the winner is a user-typed
    // override: the user's edits to start/end/title/notes are explicit
    // intent, not "missing data to fill in from the source." Skip blending
    // for override winners. Other winners (cross-source priority) still
    // blend so e.g. a Garmin/Polar pairing extends to the union of times.
    if (overrideWinner) continue

    if (member.start_time < winner.start_time) winner.start_time = member.start_time
    if (member.end_time && (!winner.end_time || member.end_time > winner.end_time)) {
      winner.end_time = member.end_time
    }
    if (member !== sorted[0] && member.data) {
      winner.data = blendData(member.data, winner.data ?? {})
    }
    if (!winner.title && member.title) winner.title = member.title
  }

  if (sourceIds.length > 1) winner.source_ids = sourceIds
  return winner
}

/**
 * Index override rows by target id to enable category-bypass and cross-window
 * pairing. Each target maps to the override that claims it; the
 * UNIQUE-on-target-id constraint in `activity_override_targets` guarantees
 * at most one override per target.
 */
const indexOverrides = (sorted: Activity[]): Map<string, number> => {
  const map = new Map<string, number>()
  for (let i = 0; i < sorted.length; i++) {
    const ov = sorted[i]
    if (ov.source === 'aurboda' && ov.override_target_ids) {
      for (const targetId of ov.override_target_ids) map.set(targetId, i)
    }
  }
  return map
}

/** Whether row `a` is eligible to be a cross-merge anchor (outer-loop seed). */
const eligibleAnchor = (
  a: Activity,
  categoryMap: Map<string, string>,
  overrideByTargetId: Map<string, number>,
): boolean => {
  if (!CROSS_MERGE_SOURCES.has(a.source)) return false
  const isOverride = a.source === 'aurboda' && !!a.override_target_ids?.length
  const targetedByOverride = a.id !== undefined && overrideByTargetId.has(a.id)
  if (isOverride || targetedByOverride) return true
  const catA = categoryMap.get(a.activity_type)
  return !!catA && CROSS_MERGEABLE_CATEGORIES.has(catA)
}

/**
 * Pair anchor i against subsequent rows in the same time window. The
 * override↔target union is handled explicitly (regardless of time drift); the
 * inner loop still respects the 120 s window so an override doesn't sweep up
 * unrelated cross-mergeable activities later in the day.
 */
const pairAnchor = (
  i: number,
  sorted: Activity[],
  categoryMap: Map<string, string>,
  idToIndex: Map<string, number>,
  parent: number[],
  rank: number[],
) => {
  const a = sorted[i]
  if (a.source === 'aurboda' && a.override_target_ids?.length) {
    // Union the override with EVERY target it claims — even when the targets
    // sit far apart in the sort (e.g. Garmin at 10:00, Strava at 10:01).
    // The 120s inner-loop window doesn't help when one target is 10 minutes
    // away from the override's own start_time.
    for (const targetId of a.override_target_ids) {
      const targetIdx = idToIndex.get(targetId)
      if (targetIdx !== undefined) ufUnion(parent, rank, i, targetIdx)
    }
  }
  for (let j = i + 1; j < sorted.length; j++) {
    if (sorted[j].start_time.getTime() - a.start_time.getTime() > CROSS_MERGE_THRESHOLD_MS) break
    if (isCrossMergePair(a, sorted[j], categoryMap)) ufUnion(parent, rank, i, j)
  }
}

const buildGroups = (parent: number[], len: number): Map<number, number[]> => {
  const groups = new Map<number, number[]>()
  for (let i = 0; i < len; i++) {
    const root = ufFind(parent, i)
    groups.getOrInsert(root, []).push(i)
  }
  return groups
}

const mergeCrossSources = (activities: Activity[], categoryMap: Map<string, string>): MergedActivity[] => {
  if (activities.length <= 1) return activities.map((a) => ({ ...a }))

  const sorted = [...activities].sort((a, b) => a.start_time.getTime() - b.start_time.getTime())
  const parent = sorted.map((_, i) => i)
  const rank = sorted.map(() => 0)
  const overrideByTargetId = indexOverrides(sorted)
  const idToIndex = new Map<string, number>()
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].id) idToIndex.set(sorted[i].id!, i)
  }

  for (let i = 0; i < sorted.length; i++) {
    if (!eligibleAnchor(sorted[i], categoryMap, overrideByTargetId)) continue
    pairAnchor(i, sorted, categoryMap, idToIndex, parent, rank)
  }

  const groups = buildGroups(parent, sorted.length)
  const result: MergedActivity[] = []
  for (const indices of groups.values()) {
    if (indices.length === 1) result.push({ ...sorted[indices[0]] })
    else result.push(mergeGroupByPriority(indices.map((i) => sorted[i])))
  }
  return result
}

/**
 * Sources whose rows are whole sessions, logged by a person or a device in one piece. Two such rows
 * of one type that only touch (one ends as the next begins) are back-to-back sessions and stay apart
 * (#981, #1488). Every other source, listed or not, is treated as fragmenting: screen-time and
 * location spans, scrobbles, deduction-rule rows cut at evaluation-window edges and Health Connect's
 * aggregated records abut by construction, so a zero gap between them still joins.
 */
const DISCRETE_SESSION_SOURCES = new Set<DataSource>([
  'aurboda',
  'calendar',
  'garmin',
  'gravl',
  'manual',
  'oura',
  'strava',
])

const isRecording = (a: Activity): boolean => a.source === 'sleep_as_android'

/** The ids of the rows that hold the user's edit of a Sleep as Android session. */
const editedRecordingIds = (activities: Activity[]): Set<string> => {
  const recordings = new Set(activities.filter(isRecording).map((a) => a.id))
  return new Set(
    activities.flatMap((a) =>
      a.id && a.source === 'aurboda' && a.override_target_ids?.some((id) => recordings.has(id)) ? [a.id] : [],
    ),
  )
}

const isEdit = (a: Activity, edits: Set<string>): boolean => a.id !== undefined && edits.has(a.id)

/** Never for a Sleep as Android session: a copy of the session before it ends exactly where it begins. */
const bridgesTouch = (a: Activity, b: Activity, edits: Set<string>): boolean =>
  ![a, b].some((row) => isRecording(row) || isEdit(row, edits)) &&
  (!DISCRETE_SESSION_SOURCES.has(a.source) || !DISCRETE_SESSION_SOURCES.has(b.source))

const isPointInTime = (a: Activity): boolean => !a.end_time || a.end_time.getTime() === a.start_time.getTime()

/** Some key both carry, other than `_`-prefixed markers, holds a different value in each. */
export const dataConflicts = (da: Activity['data'], db: Activity['data']): boolean => {
  if (!da || !db) return false
  return Object.keys(da).some(
    (key) => !key.startsWith('_') && Object.hasOwn(db, key) && !isDeepStrictEqual(da[key], db[key]),
  )
}

const durationMs = (a: Activity): number => (a.end_time ? a.end_time.getTime() - a.start_time.getTime() : 0)

/**
 * By start, then longest first: the database orders by start alone, and a span at an instant must
 * lead the points there or the first point closes as its own row before the span can absorb the rest.
 */
export const byStartThenLongest = (a: Activity, b: Activity): number =>
  a.start_time.getTime() - b.start_time.getTime() || durationMs(b) - durationMs(a)

const absorbInto = (current: MergedActivity, next: Activity) => {
  if (!current.title && next.title) current.title = next.title
  if (next.data) current.data = blendData(current.data, next.data)
}

interface PointCluster {
  ids: string[]
  members: MergedActivity[]
  row: MergedActivity
}

/**
 * Same-type point rows at one instant are separate events (a routine's doses, #1892) unless their
 * data agree or one overrides the other. Each point joins the first earlier cluster at its instant
 * that it is linked to or does not conflict with, so a duplicate of the first dose still finds it
 * past a different dose. Rows with a duration pass through. Returns the rows in order and the
 * clusters after the first at their instant, which the run loop must not join to that instant.
 */
const clusterSameInstantPoints = (
  sorted: MergedActivity[],
): { detached: Set<MergedActivity>; rows: MergedActivity[] } => {
  const rows: MergedActivity[] = []
  const detached = new Set<MergedActivity>()
  let clusters: PointCluster[] = []
  let instant: number | undefined
  const finish = () => {
    for (const c of clusters) if (c.ids.length > 1) c.row.source_ids = c.ids
  }

  for (const a of sorted) {
    if (a.start_time.getTime() !== instant) {
      finish()
      clusters = []
      instant = a.start_time.getTime()
    }
    if (!isPointInTime(a)) {
      rows.push(a)
      continue
    }
    const target =
      clusters.find((c) => c.members.some((m) => isOverrideLinked(m, a))) ??
      clusters.find((c) => !dataConflicts(c.row.data, a.data))
    if (target) {
      absorbInto(target.row, a)
      target.ids.push(...memberIds(a))
      target.members.push(a)
      continue
    }
    const cluster: PointCluster = { ids: memberIds(a), members: [a], row: { ...a } }
    if (clusters.length > 0) detached.add(cluster.row)
    clusters.push(cluster)
    rows.push(cluster.row)
  }
  finish()
  return { detached, rows }
}

/**
 * Sources whose sleeps are read back from another app or guessed from a sensor, and so give way to a
 * Sleep as Android recording. Garmin and Oura, which measure the night themselves, are not among them.
 */
const PASSED_ON_SLEEP_SOURCES = new Set<DataSource>([
  'apple_health',
  'google_fit',
  'google_health',
  'health_connect',
  'withings',
])

/** Health Connect's light, deep and REM. A timeline of only awake and sleeping tells no phases. */
const SLEEP_PHASES = new Set<unknown>([4, 5, 6])

/** Told by a timeline, or by a total per phase, which is all a Withings export holds. */
const hasSleepPhases = ({ data }: Activity): boolean =>
  (Array.isArray(data?.stages) &&
    data.stages.some((s: { stage?: unknown } | null) => SLEEP_PHASES.has(s?.stage))) ||
  STAGE_TOTAL_KEYS.some((key) => Number(data?.[key]) > 0)

const sharedMs = (a: Activity, b: Activity): number =>
  Math.min((a.end_time ?? a.start_time).getTime(), (b.end_time ?? b.start_time).getTime()) -
  Math.max(a.start_time.getTime(), b.start_time.getTime())

/** Whether [sleep] holds more than half of [recording]. */
const coversMost = (sleep: Activity, recording: Activity): boolean =>
  sharedMs(sleep, recording) > durationMs(recording) / 2

const mostOverlapping = (sleep: Activity, among: MergedActivity[]): MergedActivity | undefined =>
  among
    .filter((other) => other !== sleep && sharedMs(other, sleep) > 0)
    .toSorted((a, b) => sharedMs(b, sleep) - sharedMs(a, sleep))[0]

const isPassedOn = (a: Activity): boolean => PASSED_ON_SLEEP_SOURCES.has(a.source)

/** Folds each sleep that `givesWay` into the leader it overlaps most, as `source_ids`. Returns what is left. */
const foldSleeps = (
  sleeps: MergedActivity[],
  leaders: MergedActivity[],
  givesWay: (a: Activity) => boolean,
): MergedActivity[] =>
  sleeps.filter((sleep) => {
    const leader = givesWay(sleep) && !leaders.includes(sleep) ? mostOverlapping(sleep, leaders) : undefined
    if (leader) leader.source_ids = [...memberIds(leader), ...memberIds(sleep)]
    return !leader
  })

/**
 * Folds each sleep an edit targets into that edit, for a read whose cross-source pass has not joined them. The
 * link decides and not the overlap, as the user may have moved the edit away from the sleeps it covers.
 */
const foldEditedSleeps = (sleeps: MergedActivity[], edits: MergedActivity[]): MergedActivity[] =>
  sleeps.filter((sleep) => {
    const edit = edits.find((e) => e !== sleep && isOverrideLinked(e, sleep))
    if (edit) edit.source_ids = [...memberIds(edit), ...memberIds(sleep)]
    return !edit
  })

/**
 * Settles which sleep leads where a Sleep as Android recording overlaps passed-on ones. The leader keeps its
 * own times, title and stages, since the other may span two recordings, start earlier or hold no stages.
 * A recording with sleep phases leads. Sleep as Android also saves sleeps without phases, and there a
 * passed-on sleep that has them and covers most of the recording leads, and otherwise the recording: a
 * fragment of the night with phases does not stand for the night. A recording the user edited leads whether or
 * not the edit holds phases. Sleeps that no recording overlaps, and those of other sources, pass through.
 */
const foldSleepsAroundRecordings = (sleeps: MergedActivity[], editIds: Set<string>): MergedActivity[] => {
  if (!sleeps.some((a) => isRecording(a) || isEdit(a, editIds))) return sleeps
  const rows = sleeps.map((a) => ({ ...a }))
  const edits = rows.filter((a) => isEdit(a, editIds))
  const all = foldEditedSleeps(rows, edits)
  const measured = [...edits, ...all.filter((a) => isRecording(a) && hasSleepPhases(a))]
  const estimated = all.filter((a) => isRecording(a) && !hasSleepPhases(a))

  const afterMeasured = foldSleeps(all, measured, isPassedOn)
  const fillIns = afterMeasured.filter(
    (a) => isPassedOn(a) && hasSleepPhases(a) && estimated.some((r) => coversMost(a, r)),
  )
  // A passed-on sleep without phases follows whichever leader it overlaps, a recording only one that covers it.
  const afterFillIns = foldSleeps(
    afterMeasured,
    fillIns,
    (a) => !hasSleepPhases(a) && (isRecording(a) ? fillIns.some((f) => coversMost(f, a)) : isPassedOn(a)),
  )
  return foldSleeps(
    afterFillIns,
    estimated.filter((a) => afterFillIns.includes(a)),
    (a) => isPassedOn(a) && !fillIns.includes(a),
  )
}

/**
 * The members of a merge group whose times, title and data the merged activity shows, in the order given: the
 * user's edit when there is one, and around a Sleep as Android session the sleeps that did not give way.
 * Every member of any other group.
 */
export const leadingMembers = (members: Activity[]): Activity[] => {
  const override = pickOverrideWinner(members)
  if (override) return [override]
  const leading = new Set(foldSleepsAroundRecordings(members, editedRecordingIds(members)).map((a) => a.id))
  return members.filter((a) => leading.has(a.id))
}

/**
 * When the same activity is logged in multiple apps (e.g., Polar for HR data
 * and Gravl for workout details), this function merges them into a single
 * activity using the earliest start time and latest end time.
 *
 * Same-type rows merge when they overlap. Rows that only touch merge only when
 * `bridgesTouch` says so for the next row and the row whose end is the run's end
 * (the later-starting one on a tie); the run's earlier members end before the
 * touch point. A cross-source group counts as its winner's source.
 *
 * @param categoryMap Optional map of activity_type -> display_category. When provided,
 *   enables cross-source merge for near-simultaneous activities from different sources.
 */
// eslint-disable-next-line complexity -- TODO: refactor
const mergeSettledActivities = (
  activities: Activity[],
  categoryMap?: Map<string, string>,
): MergedActivity[] => {
  if (activities.length === 0) return []

  const input = categoryMap ? mergeCrossSources(activities, categoryMap) : activities
  const edits = editedRecordingIds(activities)

  const byType = new Map<string, Activity[]>()
  for (const a of input) {
    byType.getOrInsert(a.activity_type, []).push(a)
  }

  const result: MergedActivity[] = []

  for (const [type, sameType] of byType) {
    const typeActivities = type === 'sleep' ? foldSleepsAroundRecordings(sameType, edits) : sameType
    const { detached, rows: sorted } = clusterSameInstantPoints(typeActivities.toSorted(byStartThenLongest))

    let current: MergedActivity = { ...sorted[0] }
    let currentSourceIds: string[] = memberIds(sorted[0])
    let endingRow: Activity = sorted[0]

    for (let i = 1; i < sorted.length; i++) {
      const next = sorted[i]
      const currentEnd = current.end_time?.getTime() ?? current.start_time.getTime()
      const nextStart = next.start_time.getTime()
      const sharesStart = nextStart === current.start_time.getTime()
      const separateEvent = sharesStart && detached.has(next) && isPointInTime(current)
      // A shared start is an overlap even when the run so far has no duration.
      const overlaps = currentEnd > nextStart || sharesStart
      const touches = currentEnd === nextStart

      if (!separateEvent && (overlaps || (touches && bridgesTouch(endingRow, next, edits)))) {
        const nextEnd = next.end_time?.getTime()
        if (nextEnd !== undefined && nextEnd >= currentEnd) endingRow = next
        if (
          nextEnd !== undefined &&
          (current.end_time === undefined || nextEnd > current.end_time.getTime())
        ) {
          current.end_time = next.end_time
        }

        absorbInto(current, next)
        currentSourceIds.push(...memberIds(next))
      } else {
        if (currentSourceIds.length > 1) {
          current.source_ids = currentSourceIds
        }
        result.push(current)
        current = { ...next }
        currentSourceIds = memberIds(next)
        endingRow = next
      }
    }

    if (currentSourceIds.length > 1) {
      current.source_ids = currentSourceIds
    }
    result.push(current)
  }

  result.sort((a, b) => a.start_time.getTime() - b.start_time.getTime())

  // Second pass: absorb generic exercises (other_workout, unknown, no subtype)
  // into overlapping specific activities of a different type.
  return absorbGenericExercises(result)
}

/**
 * A session still being logged live (#1657) stays its own row, with its own id, start time and
 * `in_progress`, so the page that continues it finds it; it merges once it is finished (#1690).
 */
const isOpenSession = (a: Activity): boolean => a.data?.in_progress === true && !a.override_target_ids?.length

export const mergeOverlappingActivities = (
  activities: Activity[],
  categoryMap?: Map<string, string>,
): MergedActivity[] => {
  const open = activities.filter(isOpenSession)
  if (open.length === 0) return mergeSettledActivities(activities, categoryMap)
  const settled = mergeSettledActivities(
    activities.filter((a) => !isOpenSession(a)),
    categoryMap,
  )
  return [...settled, ...open.map((a) => ({ ...a }))].sort(
    (a, b) => a.start_time.getTime() - b.start_time.getTime(),
  )
}

const isGenericExercise = (a: MergedActivity): boolean => a.activity_type === 'exercise'

const findAbsorbingActivity = (
  gStart: number,
  gEnd: number,
  sorted: MergedActivity[],
  skipIndices: Set<number>,
  genericIndex: number,
): MergedActivity | undefined => {
  for (let j = 0; j < sorted.length; j++) {
    if (j === genericIndex || skipIndices.has(j) || isGenericExercise(sorted[j])) continue
    const oStart = sorted[j].start_time.getTime()
    const oEnd = sorted[j].end_time?.getTime() ?? oStart
    const overlapMs = Math.min(gEnd, oEnd) - Math.max(gStart, oStart)
    if (overlapMs > 0 && overlapMs / (gEnd - gStart) > 0.5) return sorted[j]
  }
  return undefined
}

/** Requires input sorted by start_time. */
const absorbGenericExercises = (sorted: MergedActivity[]): MergedActivity[] => {
  const absorbed = new Set<number>()

  for (let i = 0; i < sorted.length; i++) {
    if (!isGenericExercise(sorted[i]) || absorbed.has(i)) continue

    const generic = sorted[i]
    const gStart = generic.start_time.getTime()
    const gEnd = generic.end_time?.getTime() ?? gStart
    if (gEnd <= gStart) continue

    const match = findAbsorbingActivity(gStart, gEnd, sorted, absorbed, i)
    if (match) {
      if (generic.start_time < match.start_time) match.start_time = generic.start_time
      if (generic.end_time && (!match.end_time || generic.end_time > match.end_time)) {
        match.end_time = generic.end_time
      }
      absorbed.add(i)
    }
  }

  return sorted.filter((_, i) => !absorbed.has(i))
}

export const findMergedGroupForActivity = (
  mergedResults: MergedActivity[],
  rawActivities: Activity[],
  activityId: string,
): Activity[] => {
  const mergedGroup = mergedResults.find((m) => m.id === activityId || m.source_ids?.includes(activityId))
  if (!mergedGroup) return []

  const groupIds = new Set(mergedGroup.source_ids ?? (mergedGroup.id ? [mergedGroup.id] : []))

  return rawActivities
    .filter((a) => a.id !== undefined && groupIds.has(a.id))
    .sort((a, b) => a.start_time.getTime() - b.start_time.getTime())
}

/**
 * Cheap eligibility check: activity is a candidate for cross-source/same-type merge. A sleep is one from
 * every source, so a Withings night that arrives after the same night from another source is marked too.
 */
export const isSupersedable = (a: Activity): boolean =>
  CROSS_MERGE_SOURCES.has(a.source) || a.activity_type === 'sleep'
