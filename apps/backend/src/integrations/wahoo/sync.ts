/**
 * One pass over the user's Wahoo workouts, newest first: each page's workouts that still need work
 * have their FIT file sent through an archive import of the source `activity_files`, one run per
 * pass, so they land exactly as a manual upload. Each workout's outcome is kept in `wahoo_workouts`.
 *
 * The walk from page 1 stops at the first page where every workout is settled. Until the whole list
 * has been walked once, the pass then goes on from the page stored in `wahoo_history`. Wahoo's rate
 * limit is per app, shared by every user of the server: the pass stops when it runs low, keeps what it
 * settled and the page it stopped on, and the next pass goes on from there. New workouts only push
 * older ones to later pages, so going on from a stored page may see a workout again but never skips one.
 * A page past the first is listed again only through that stored page, so it stays on the first page
 * that holds a failed workout with attempts left.
 */
import { addDays, isAfter } from 'date-fns'

import type { SyncState, WahooHistory, WahooWorkoutOutcome, WahooWorkoutRecord } from '../../db/index.ts'
import type { ServerSideActivityFileImports } from '../../services/archive-imports/server-side.ts'
import type { auditInfo, auditWarn } from '../../services/audit-log.ts'
import type { WahooAnswer, WahooClient, WahooRateLimit, WahooWorkout, WahooWorkoutPage } from './client.ts'

import { MAX_ACTIVITY_FILE_BYTES } from '../../services/activity-files/parse.ts'
import { rateLimitedState } from '../../services/sync-hold.ts'
import { isRedirectRefused, isWahooApiError, WAHOO_PROVIDER, wahooRetryAt } from './client.ts'

export const WAHOO_DATA_TYPE = 'workouts'
export const WAHOO_PAGE_SIZE = 30
export const WAHOO_MAX_FAILED_ATTEMPTS = 3
/** Wahoo may still be processing a ride that has no file yet. */
export const WAHOO_NO_FILE_RETRY_DAYS = 3
/** The domain a webhook event's file link must be under; any other is left for the pass, which asks the API. */
const WEBHOOK_FILE_HOST = 'wahooligan.com'
/** Calls left in Wahoo's window at which a pass stops, so a manual action still gets through. */
const RATE_LIMIT_RESERVE = 2
const SYNCING_HEARTBEAT_WORKOUTS = 10
/** A bound on a walk Wahoo never ends (full pages for ever, no `total`): 60,000 workouts. */
export const WAHOO_MAX_PAGES_PER_PASS = 2000

export interface WahooSyncDeps {
  client: Pick<
    WahooClient,
    'downloadFile' | 'getAccessToken' | 'getUser' | 'getWorkout' | 'isConnected' | 'listWorkouts'
  >
  getSyncState: (user: string) => Promise<SyncState | null>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  getWorkouts: (user: string, workoutIds: number[]) => Promise<Map<number, WahooWorkoutRecord>>
  setWorkoutOutcome: (user: string, workoutId: number, outcome: WahooWorkoutOutcome) => Promise<void>
  getHistory: (user: string) => Promise<WahooHistory>
  setHistory: (user: string, history: WahooHistory) => Promise<void>
  /** The Wahoo user id webhook events are matched by, or null when the user has no mapping yet. */
  getMappedWahooUserId: (user: string) => Promise<string | null>
  getUsernameByWahooUserId: (wahooUserId: string) => Promise<string | null>
  saveWahooUserMapping: (wahooUserId: string, user: string) => Promise<void>
  imports: ServerSideActivityFileImports
  /** Wahoo's rate limit is per app: a hold one user's pass hit holds every user's. */
  appHold: WahooAppHold
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
  now: () => Date
}

export interface WahooAppHold {
  until: () => Date | null
  holdUntil: (until: Date) => void
}

/** The server-wide rate-limit hold, kept in memory: a restart forgets it and the first call finds it again. */
export const createWahooAppHold = (): WahooAppHold => {
  let held: Date | null = null
  return {
    holdUntil: (until) => {
      if (!held || isAfter(until, held)) held = until
    },
    until: () => held,
  }
}

export interface WahooSyncResult {
  /** rate_limited: stopped early on Wahoo's rate limit; skipped: a stored hold had not passed yet. */
  status: 'success' | 'rate_limited' | 'skipped' | 'error' | 'not_connected'
  workouts_found: number
  workouts_imported: number
  workouts_without_file: number
  workouts_failed: number
  retry_after?: Date
  error?: string
}

/** Whether a workout still needs a pass: never seen, failed fewer than three times, or recently without a file. */
export const workoutNeedsWork = (record: WahooWorkoutRecord | undefined, now: Date): boolean => {
  if (!record) return true
  if (record.outcome === 'failed') return record.attempts < WAHOO_MAX_FAILED_ATTEMPTS
  if (record.outcome === 'no_file') return isAfter(addDays(record.updated_at, WAHOO_NO_FILE_RETRY_DAYS), now)
  return false
}

/** The path a workout's file is imported under, by a pass and a webhook event alike: `wahoo/<id> <name>.fit`. */
export const wahooImportPath = (workout: Pick<WahooWorkout, 'id' | 'name'>): string => {
  const name = (workout.name ?? '')
    .replaceAll(/[\u0000-\u001f\u007f/\\]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
  return `wahoo/${workout.id}${name ? ` ${name}` : ''}.fit`
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** A workout Wahoo answers 4xx for (gone, forbidden) is a failure of that workout, not of the pass. */
const isWorkoutRefusal = (error: unknown): boolean =>
  isWahooApiError(error) &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 401 &&
  error.status !== 429

const syncState = (status: SyncState['status'], extra: Partial<SyncState> = {}): SyncState => ({
  data_type: WAHOO_DATA_TYPE,
  provider: WAHOO_PROVIDER,
  status,
  ...extra,
})

/** The pass ends here for now: on Wahoo's rate limit (`holdUntil` says until when) or on the page ceiling. */
const STOPPED = Symbol('stopped')

/** What importing one workout's file needs; a pass and a webhook event each bring their own run. */
interface FileImport {
  user: string
  origin: 'wahoo' | 'wahoo_webhook'
  followRedirects: boolean
  deps: { client: Pick<WahooClient, 'downloadFile'>; imports: ServerSideActivityFileImports }
  runId: string | null
}

interface Pass extends FileImport {
  deps: WahooSyncDeps
  token: string
  now: Date
  counts: Omit<WahooSyncResult, 'error' | 'retry_after' | 'status'>
  /** Set once Wahoo's rate limit runs low or answers 429: the pass stops and goes on after it. */
  holdUntil: Date | null
  pagesListed: number
}

const watchRateLimit = (pass: Pass, rateLimit: WahooRateLimit) => {
  if (rateLimit.remaining !== undefined && rateLimit.remaining <= RATE_LIMIT_RESERVE) {
    pass.holdUntil = wahooRetryAt(rateLimit, pass.deps.now())
  }
}

const call = async <T>(pass: Pass, request: () => Promise<WahooAnswer<T>>): Promise<T | typeof STOPPED> => {
  try {
    const answer = await request()
    watchRateLimit(pass, answer.rateLimit)
    return answer.body
  } catch (error) {
    if (!isWahooApiError(error) || error.status !== 429) throw error
    pass.holdUntil = wahooRetryAt(error.rateLimit, pass.deps.now())
    return STOPPED
  }
}

const settle = async (pass: Pass, workoutId: number, outcome: WahooWorkoutOutcome) => {
  await pass.deps.setWorkoutOutcome(pass.user, workoutId, outcome)
  if (outcome === 'imported') pass.counts.workouts_imported++
  if (outcome === 'no_file') pass.counts.workouts_without_file++
  if (outcome === 'failed') pass.counts.workouts_failed++
}

const isLastPage = (answer: WahooWorkoutPage, page: number): boolean =>
  answer.workouts.length < WAHOO_PAGE_SIZE ||
  (answer.total !== undefined && page * WAHOO_PAGE_SIZE >= answer.total)

const importFile = async (
  job: FileImport,
  workoutId: number,
  path: string,
  url: string,
): Promise<WahooWorkoutOutcome> => {
  const { deps, followRedirects, user } = job
  const openRun = async () => (job.runId ??= await deps.imports.start(user, job.origin))
  let bytes: Uint8Array
  try {
    bytes = await deps.client.downloadFile(url, MAX_ACTIVITY_FILE_BYTES, { followRedirects })
  } catch (error) {
    if (isRedirectRefused(error)) throw error
    const runId = await openRun()
    await deps.imports.recordFailed(user, runId, `wahoo:${workoutId}`, `${path}: ${errorText(error)}`)
    return 'failed'
  }
  const runId = await openRun()
  const imported = await deps.imports.importFile(user, runId, path, bytes)
  if (imported.ok) return imported.outcome === 'failed' ? 'failed' : 'imported'
  if (imported.runClosed) throw new Error(`The import of this Wahoo sync was closed: ${imported.error}`)
  await deps.imports.recordFailed(user, runId, `wahoo:${workoutId}`, `${path}: ${imported.error}`)
  return 'failed'
}

const importWorkout = async (
  pass: Pass,
  workout: WahooWorkout,
): Promise<WahooWorkoutOutcome | typeof STOPPED> => {
  let detail: WahooWorkout | typeof STOPPED
  try {
    detail = await call(pass, () => pass.deps.client.getWorkout(pass.token, workout.id))
  } catch (error) {
    if (!isWorkoutRefusal(error)) throw error
    await settle(pass, workout.id, 'failed')
    return 'failed'
  }
  if (detail === STOPPED) return STOPPED

  const url = detail.workout_summary?.file?.url
  const path = wahooImportPath({ id: workout.id, name: detail.name ?? workout.name })
  const outcome = url ? await importFile(pass, workout.id, path, url) : 'no_file'
  await settle(pass, workout.id, outcome)
  return outcome
}

/** A failure that leaves the workout attempts, counted as `setWorkoutOutcome` counts them. */
const hasAttemptsLeft = (outcome: WahooWorkoutOutcome, before: WahooWorkoutRecord | undefined): boolean =>
  outcome === 'failed' && (before?.attempts ?? 0) + 1 < WAHOO_MAX_FAILED_ATTEMPTS

const heartbeat = (pass: Pass) => pass.deps.upsertSyncState(pass.user, syncState('syncing'))

/** STOPPED: the pass stopped before the page was fully handled. `retry`: a workout on it failed with attempts left. */
type PageOutcome = typeof STOPPED | { due: number; last: boolean; retry: boolean }

/** Lists one page and imports its workouts that need work, oldest first. */
const handlePage = async (pass: Pass, page: number): Promise<PageOutcome> => {
  const { deps, user } = pass
  if (pass.holdUntil || pass.pagesListed >= WAHOO_MAX_PAGES_PER_PASS) return STOPPED
  pass.pagesListed++
  const answer = await call(pass, () => deps.client.listWorkouts(pass.token, page, WAHOO_PAGE_SIZE))
  if (answer === STOPPED) return STOPPED
  const workouts = answer.workouts ?? []
  const settled = await deps.getWorkouts(
    user,
    workouts.map((workout) => workout.id),
  )
  const due = workouts.filter((workout) => workoutNeedsWork(settled.get(workout.id), pass.now))
  pass.counts.workouts_found += due.length
  let retry = false
  for (const [index, workout] of [...due].reverse().entries()) {
    const outcome = pass.holdUntil ? STOPPED : await importWorkout(pass, workout)
    if (outcome === STOPPED) return STOPPED
    retry ||= hasAttemptsLeft(outcome, settled.get(workout.id))
    if ((index + 1) % SYNCING_HEARTBEAT_WORKOUTS === 0) await heartbeat(pass)
  }
  return { due: due.length, last: isLastPage({ ...answer, workouts }, page), retry }
}

/**
 * Stores the walk's progress. A failed workout with attempts left is found again on page 1, which every
 * walk lists. Past page 1 nothing lists its page again, so the stored page stays on the first such page,
 * reopening a complete history, and the next walk goes on from there; the attempt cap ends that after
 * three passes. A workout without a file does not hold the page: it would for three days.
 */
const historyKeeper = (pass: Pass) => {
  let retryFrom: number | null = null
  const store = (next: WahooHistory) =>
    pass.deps.setHistory(
      pass.user,
      retryFrom !== null && retryFrom < next.next_page ? { complete: false, next_page: retryFrom } : next,
    )
  return {
    handled: (page: number, outcome: { retry: boolean }) => {
      if (outcome.retry && page > 1) retryFrom ??= page
    },
    reopen: async () => {
      if (retryFrom !== null) await store({ complete: false, next_page: retryFrom })
    },
    stopAt: (page: number) => store({ complete: false, next_page: page }),
    store,
  }
}

/**
 * The walk from page 1 to the first settled page, then, while the history is not complete, on from the
 * stored page to the end. A stop past page 1 stores the page it stopped on, even
 * when the history had been complete: the pages before it are settled now and would hide the
 * workouts left on and after it. A stop on page 1 leaves its unsettled workouts first in the list,
 * where the next walk finds them. A pass that fails on a page stores it the same way.
 */
const walk = async (pass: Pass): Promise<void> => {
  const history = await pass.deps.getHistory(pass.user)
  const keeper = historyKeeper(pass)
  const handle = async (page: number): Promise<PageOutcome> => {
    try {
      return await handlePage(pass, page)
    } catch (error) {
      if (page > 1) await keeper.stopAt(page).catch(() => undefined)
      throw error
    }
  }

  let page = 1
  for (; ; page++) {
    const outcome = await handle(page)
    if (outcome === STOPPED) return page > 1 ? keeper.stopAt(page) : undefined
    keeper.handled(page, outcome)
    if (outcome.last) return keeper.store({ complete: true, next_page: page + 1 })
    if (outcome.due === 0) break
    await heartbeat(pass)
  }
  if (history.complete) return keeper.reopen()

  for (page = Math.max(history.next_page, page + 1); ; page++) {
    const outcome = await handle(page)
    if (outcome === STOPPED) return keeper.stopAt(page)
    keeper.handled(page, outcome)
    if (outcome.last) return keeper.store({ complete: true, next_page: page + 1 })
    await keeper.store({ complete: false, next_page: page + 1 })
    await heartbeat(pass)
  }
}

/**
 * Users connected before webhooks have no mapping: one `/v1/user` call fills it in, best effort. A Wahoo
 * account another user holds stays theirs, since only connecting moves it: two users of one account would
 * otherwise take the mapping from each other on every pass.
 */
const fillInUserMapping = async (pass: Pass): Promise<void> => {
  const { deps, user } = pass
  try {
    if (await deps.getMappedWahooUserId(user)) return
    const wahooUser = await call(pass, () => deps.client.getUser(pass.token))
    if (wahooUser === STOPPED) return
    const wahooUserId = String(wahooUser.id)
    if (await deps.getUsernameByWahooUserId(wahooUserId)) return
    await deps.saveWahooUserMapping(wahooUserId, user)
  } catch (error) {
    await deps.auditWarn(
      user,
      'sync',
      'The Wahoo user could not be looked up; webhook events will not find it',
      {
        error: errorText(error),
      },
    )
  }
}

const finishPass = async (pass: Pass): Promise<WahooSyncResult> => {
  const { counts, deps, user } = pass
  if (pass.runId) await deps.imports.complete(user, pass.runId)
  const retryAfter = pass.holdUntil
  if (retryAfter) deps.appHold.holdUntil(retryAfter)
  await deps.upsertSyncState(
    user,
    retryAfter
      ? syncState('rate_limited', {
          ...rateLimitedState(retryAfter, 'Rate limited by the Wahoo API'),
          last_sync_time: deps.now(),
        })
      : syncState('idle', { last_sync_time: deps.now() }),
  )
  if (retryAfter) {
    deps.auditInfo(user, 'sync', 'Wahoo rate limit reached; the next sync goes on from here', {
      ...counts,
      retry_after: retryAfter.toISOString(),
    })
    return { ...counts, retry_after: retryAfter, status: 'rate_limited' }
  }
  if (counts.workouts_found > 0) {
    deps.auditInfo(user, 'sync', 'Wahoo sync handled new workouts', { ...counts })
  }
  return { ...counts, status: 'success' }
}

const failPass = async (pass: Pass, error: unknown): Promise<WahooSyncResult> => {
  const { counts, deps, user } = pass
  if (pass.runId) await deps.imports.complete(user, pass.runId).catch(() => undefined)
  const authFailed = isWahooApiError(error) && error.status === 401
  const message = authFailed ? 'Wahoo refused the access token; connect again' : errorText(error)
  await deps.upsertSyncState(
    user,
    syncState('error', { error_message: message, ...(authFailed ? { auth_failed_at: deps.now() } : {}) }),
  )
  deps.auditWarn(user, 'sync', 'Wahoo sync failed', { error: message })
  return { ...counts, error: message, status: 'error' }
}

export const syncWahooWorkouts = async (user: string, deps: WahooSyncDeps): Promise<WahooSyncResult> => {
  const counts = { workouts_failed: 0, workouts_found: 0, workouts_imported: 0, workouts_without_file: 0 }
  if (!(await deps.client.isConnected(user))) return { ...counts, status: 'not_connected' }

  const now = deps.now()
  const appHeld = deps.appHold.until()
  if (appHeld && isAfter(appHeld, now)) return { ...counts, retry_after: appHeld, status: 'skipped' }
  const held = (await deps.getSyncState(user))?.retry_after
  if (held && isAfter(held, now)) return { ...counts, retry_after: held, status: 'skipped' }

  await deps.upsertSyncState(user, syncState('syncing'))
  const pass: Pass = {
    counts,
    deps,
    followRedirects: true,
    holdUntil: null,
    now,
    origin: 'wahoo',
    pagesListed: 0,
    runId: null,
    token: '',
    user,
  }
  try {
    pass.token = await deps.client.getAccessToken(user)
    await fillInUserMapping(pass)
    await walk(pass)
    return await finishPass(pass)
  } catch (error) {
    return failPass(pass, error)
  }
}

export interface WahooWebhookImportDeps {
  client: Pick<WahooClient, 'downloadFile'>
  imports: ServerSideActivityFileImports
  getWorkouts: WahooSyncDeps['getWorkouts']
  setWorkoutOutcome: WahooSyncDeps['setWorkoutOutcome']
  auditWarn: typeof auditWarn
}

export interface WahooWebhookWorkout {
  id: number
  name?: string | null
  fileUrl?: string | null
}

const parsedUrl = (url: string): URL | null => {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/**
 * Whether a webhook event's file link is a plain https link to Wahoo's CDN. The webhook is authenticated
 * by a shared token only, so a link to anything else is not fetched.
 */
export const isWahooWebhookFileUrl = (link: string): boolean => {
  const url = parsedUrl(link)
  return (
    url !== null &&
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    (url.hostname === WEBHOOK_FILE_HOST || url.hostname.endsWith(`.${WEBHOOK_FILE_HOST}`))
  )
}

export type WahooWebhookImportOutcome = WahooWorkoutOutcome | 'already_imported'

/**
 * Imports the workout a webhook event announced, in a run of its own. The event carries the file's CDN
 * link, so no Wahoo API call is spent. Without a link, or with one that is not Wahoo's CDN or that
 * redirects, the workout is settled `no_file`, which the scheduled pass tries again with the link the
 * API names.
 */
export const importWahooWebhookWorkout = async (
  user: string,
  workout: WahooWebhookWorkout,
  deps: WahooWebhookImportDeps,
): Promise<WahooWebhookImportOutcome> => {
  if ((await deps.getWorkouts(user, [workout.id])).get(workout.id)?.outcome === 'imported') {
    return 'already_imported'
  }
  const { fileUrl } = workout
  const leaveForPass = async (warning?: string): Promise<'no_file'> => {
    if (fileUrl && warning) {
      await deps.auditWarn(user, 'sync', `${warning}; left for the scheduled sync`, {
        host: parsedUrl(fileUrl)?.hostname ?? 'unreadable',
        workout_id: workout.id,
      })
    }
    await deps.setWorkoutOutcome(user, workout.id, 'no_file')
    return 'no_file'
  }
  if (!fileUrl) return leaveForPass()
  if (!isWahooWebhookFileUrl(fileUrl)) {
    return leaveForPass("Wahoo webhook named a file link that is not a plain https link to Wahoo's CDN")
  }

  const job: FileImport = { deps, followRedirects: false, origin: 'wahoo_webhook', runId: null, user }
  try {
    const outcome = await importFile(job, workout.id, wahooImportPath(workout), fileUrl)
    await deps.setWorkoutOutcome(user, workout.id, outcome)
    if (job.runId) await deps.imports.complete(user, job.runId)
    return outcome
  } catch (error) {
    if (isRedirectRefused(error)) {
      return leaveForPass('A redirect from the file link of a Wahoo webhook was refused')
    }
    if (job.runId) await deps.imports.complete(user, job.runId).catch(() => undefined)
    throw error
  }
}
