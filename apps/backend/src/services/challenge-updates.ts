/**
 * Posts in a challenge's thread when a member gets better at something, for the members who switched it on.
 *
 * Runs after the computed metrics, so seconds after an activity is saved and every five minutes. How long an
 * improvement has waited is in the database and not in a timer: a restart loses nothing, and of two
 * processes that see the same improvement one posts it.
 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

import type {
  ChallengeParticipationRecord,
  ChallengeRecord,
  ChallengeUpdatesRecord,
  ChallengeUpdatesState,
} from '../db/index.ts'

import {
  listEnabledChallengeUpdates,
  listRunningChangeChallenges,
  listRunningChangeParticipations,
  saveChallengeUpdates,
} from '../db/index.ts'
import {
  bestAt,
  type Milestone,
  MILESTONE_AFTER_END_MS,
  MILESTONE_MAX_ATTEMPTS,
  MILESTONE_MORNING_HOUR,
  MILESTONE_RETRY_MS,
  MILESTONE_WAIT_MS,
  type MilestoneRows,
  milestones,
  milestoneText,
  type RowValues,
} from './challenge-milestones.ts'
import { memberMilestoneRows, memberMilestoneStamp, type ScoredChallenge } from './challenge-spec.ts'
import { addChallengeComment, type ChallengeThreadDeps } from './challenge-thread.ts'
import { hostedChallengeUrl } from './challenge-updates-switch.ts'
import { dayKey } from './day-keys.ts'
import { getUserTimezone } from './settings.ts'

export interface OwnChallenge extends ScoredChallenge {
  challenge_url: string
}

type RunningWindow = { endedAfter: Date; startedBefore: Date }

export interface ChallengeUpdatesDeps {
  getTimezone: (user: string) => Promise<string>
  listEnabled: (user: string) => Promise<ChallengeUpdatesRecord[]>
  listHosted: (user: string, window: RunningWindow) => Promise<ChallengeRecord[]>
  listJoined: (user: string, window: RunningWindow) => Promise<ChallengeParticipationRecord[]>
  now: () => Date
  /** Posts for the participants of the challenge; false (or a throw) when it was refused. */
  post: (user: string, challengeUrl: string, message: string) => Promise<boolean>
  rowsOf: (user: string, challenge: OwnChallenge, now: Date) => Promise<MilestoneRows>
  save: typeof saveChallengeUpdates
  stampOf: (user: string, challenge: OwnChallenge, now: Date) => Promise<string>
  webHost: string
}

export const createChallengeUpdatesDeps = (thread: ChallengeThreadDeps): ChallengeUpdatesDeps => ({
  getTimezone: getUserTimezone,
  listEnabled: listEnabledChallengeUpdates,
  listHosted: listRunningChangeChallenges,
  listJoined: listRunningChangeParticipations,
  now: () => new Date(),
  post: async (user, challenge_url, message) => {
    const result = await addChallengeComment(thread, user, {
      audience: 'participants',
      challenge_url,
      message,
    })
    if (!result.ok) {
      console.warn(`⚠️ Challenge update of ${user} refused by ${challenge_url}: ${result.error}`)
    }
    return result.ok
  },
  rowsOf: memberMilestoneRows,
  save: saveChallengeUpdates,
  stampOf: memberMilestoneStamp,
  webHost: thread.webHost,
})

/** The running challenges scored by improvement that the user takes part in, as host or member. */
const listOwnChallenges = async (
  deps: ChallengeUpdatesDeps,
  user: string,
  now: Date,
): Promise<Map<string, OwnChallenge>> => {
  const window = { endedAfter: new Date(now.getTime() - MILESTONE_AFTER_END_MS), startedBefore: now }
  const [hosted, joined] = await Promise.all([deps.listHosted(user, window), deps.listJoined(user, window)])
  const own = [
    ...joined,
    ...hosted.map((challenge) => ({
      ...challenge,
      challenge_url: hostedChallengeUrl(deps.webHost, user, challenge.slug),
    })),
  ]
  return new Map(
    own.map(({ challenge_url, end_ts, spec, start_ts, timezone }) => [
      challenge_url,
      { challenge_url, end_ts, spec, start_ts, timezone },
    ]),
  )
}

/** Changes when the values of a challenge are measured in another way or from another start. */
const specKey = ({ spec, start_ts, timezone }: OwnChallenge): string =>
  createHash('sha256')
    .update(JSON.stringify([spec, start_ts, timezone]))
    .digest('hex')

const elapsed = (since: Date | null, wait: number, now: Date): boolean =>
  since === null || now.getTime() - since.getTime() >= wait

const hourIn = (time: Date, tz: string): number =>
  Temporal.Instant.fromEpochMilliseconds(time.getTime()).toZonedDateTimeISO(tz).hour

/** One post a day; what came after it waits for the next morning, so that nobody is notified at midnight. */
const isDayFree = ({ changed_at, last_posted_at }: ChallengeUpdatesState, now: Date, tz: string): boolean => {
  if (last_posted_at === null) return true
  const lastDay = dayKey(last_posted_at, tz)
  if (lastDay === dayKey(now, tz)) return false
  const heldBack = changed_at !== null && dayKey(changed_at, tz) === lastDay
  return !heldBack || hourIn(now, tz) >= MILESTONE_MORNING_HOUR
}

const isDue = (state: ChallengeUpdatesState, now: Date, tz: string): boolean =>
  state.pending !== null &&
  elapsed(state.changed_at, MILESTONE_WAIT_MS, now) &&
  elapsed(state.failed_at, MILESTONE_RETRY_MS, now) &&
  isDayFree(state, now, tz)

const NOTHING_PENDING = { changed_at: null, failed_at: null, failed_attempts: 0, pending: null }

const valuesOf = (improvements: readonly Milestone[]): RowValues =>
  Object.fromEntries(improvements.map(({ id, to }) => [id, to]))

const withPending = (
  state: ChallengeUpdatesState,
  improvements: readonly Milestone[],
  now: Date,
): ChallengeUpdatesState => {
  if (improvements.length === 0) return { ...state, ...NOTHING_PENDING }
  const pending = valuesOf(improvements)
  return isDeepStrictEqual(pending, state.pending)
    ? state
    : { ...state, ...NOTHING_PENDING, changed_at: now, pending }
}

/** What is kept when posting failed: another try in an hour, or after the last one that it is old news. */
const afterFailure = (
  before: ChallengeUpdatesState,
  announced: ChallengeUpdatesState,
  now: Date,
): ChallengeUpdatesState => {
  const failed_attempts = before.failed_attempts + 1
  return failed_attempts >= MILESTONE_MAX_ATTEMPTS
    ? { ...announced, last_posted_at: before.last_posted_at }
    : { ...before, failed_at: now, failed_attempts }
}

const postOrGiveBack = async (
  deps: ChallengeUpdatesDeps,
  user: string,
  record: ChallengeUpdatesRecord,
  state: ChallengeUpdatesState,
  message: string,
  now: Date,
): Promise<void> => {
  const announced = {
    ...state,
    ...NOTHING_PENDING,
    best: { ...state.best, ...state.pending },
    last_posted_at: now,
  }
  if (!(await deps.save(user, record, announced))) return
  const posted = await deps.post(user, record.challenge_url, message).catch((error: unknown) => {
    console.error(`⚠️ Challenge update of ${user} failed for ${record.challenge_url}:`, error)
    return false
  })
  if (!posted) await deps.save(user, { ...record, last_posted_at: now }, afterFailure(state, announced, now))
}

const updateChallengeThread = async (
  deps: ChallengeUpdatesDeps,
  user: string,
  challenge: OwnChallenge,
  record: ChallengeUpdatesRecord,
  { now, tz }: { now: Date; tz: string },
): Promise<void> => {
  const spec_key = specKey(challenge)
  const isNew = record.spec_key !== spec_key
  // Read before the values, so that a change landing in between makes the next run differ.
  const stamp = await deps.stampOf(user, challenge, now)
  if (!isNew && stamp === record.stamp && !isDue(record, now, tz)) return

  const { rows, total } = await deps.rowsOf(user, challenge, now)
  const firstLook = record.spec_key === null ? record.enabled_at : now
  const { best, improvements } = milestones({
    best: isNew ? bestAt(rows, firstLook) : record.best,
    now,
    rows,
    // Not the last post: a set logged in a session that goes on after it has the time the session started.
    since: record.enabled_at,
  })
  const read = { ...record, ...(isNew && NOTHING_PENDING), best, spec_key, stamp }
  const state = withPending(read, improvements, now)
  if (isDue(state, now, tz)) {
    await postOrGiveBack(deps, user, record, state, milestoneText(challenge.spec, improvements, total), now)
  } else {
    await deps.save(user, record, state)
  }
}

/** Posts what the user got better at in their running challenges. One that fails does not stop the others. */
export const postChallengeUpdates = async (deps: ChallengeUpdatesDeps, user: string): Promise<void> => {
  const enabled = await deps.listEnabled(user)
  if (enabled.length === 0) return
  const now = deps.now()
  const challenges = await listOwnChallenges(deps, user, now)
  const running = enabled.flatMap((record) => {
    const challenge = challenges.get(record.challenge_url)
    return challenge ? [{ challenge, record }] : []
  })
  if (running.length === 0) return

  const tz = await deps.getTimezone(user)
  const errors: unknown[] = []
  for (const { challenge, record } of running) {
    try {
      await updateChallengeThread(deps, user, challenge, record, { now, tz })
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `Challenge updates failed: ${errors.map(String).join('; ')}`)
  }
}
