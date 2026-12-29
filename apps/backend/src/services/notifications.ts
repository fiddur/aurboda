import {
  isNotificationType,
  type Notification,
  type NotificationAction,
  type NotificationsQuery,
  type NotificationsResponse,
  type NotificationType,
  notificationGroupLabels,
  notificationGroups,
  notificationTypeDefaults,
  notificationTypeInfo,
  notificationTypes,
  type NotificationTypeSetting,
} from '@aurboda/api-spec'

import type { CentralImportJobEntity } from './central-import-jobs.ts'

import {
  countUnreadNotifications,
  emitLiveNotify,
  getNotificationById,
  getNotificationPreference,
  insertNotification,
  listNotificationPreferences,
  listNotifications,
  type ListNotificationsOptions,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationInsert,
  type NotificationPageRow,
  type NotificationPreferencePatch,
  type NotificationPreferenceRecord,
  type NotificationPreferenceStart,
  type NotificationRecord,
  type NotificationRevisionPatch,
  type NotificationTarget,
  pruneNotifications,
  reviseNotification,
  reviseOpenNotifications,
  upsertNotificationPreference,
} from '../db/index.ts'
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.ts'

const DAY_MS = 24 * 60 * 60 * 1000
export const READ_RETENTION_DAYS = 90
export const MAX_RETENTION_DAYS = 365

export interface RaiseNotificationInput {
  type: NotificationType
  title: string
  body?: string
  link?: string
  data?: Record<string, unknown>
  dedupe_key?: string
  actions?: NotificationAction[]
}

export type NotificationPing = (user: string) => void | Promise<void>

const pingNotificationStreams: NotificationPing = (user) => emitLiveNotify(user, 'notification')

type LogError = (message: string, error: unknown) => void

const defaultLogError: LogError = (message, error) => console.error(message, error)

/** A ping never fails or delays its caller: a throw or a rejection is only logged. */
const firePing =
  (ping: NotificationPing | undefined, logError: LogError) =>
  (user: string): void => {
    if (ping == null) return
    void Promise.resolve()
      .then(() => ping(user))
      .catch((error: unknown) => logError(`⚠️ Failed to ping ${user}'s live notifications:`, error))
  }

/**
 * A type split off from another one starts from the older type's switches until the user sets its
 * own, so a type someone turned off does not come back under a new name.
 */
export const preferenceFallback: Partial<Record<NotificationType, NotificationType>> = {
  challenge_reply: 'challenge_comment',
}

const fallbackOf = (type: string): NotificationType | undefined =>
  preferenceFallback[type as NotificationType]

export interface NotifierDeps {
  getPreference: (
    user: string,
    type: string,
  ) => Promise<Pick<NotificationPreferenceRecord, 'in_app' | 'push'> | null>
  insert: (user: string, input: NotificationInsert) => Promise<NotificationRecord | null>
  prune: (user: string, readBefore: Date, anyBefore: Date) => Promise<number>
  revise: (
    user: string,
    target: NotificationTarget,
    patch: NotificationRevisionPatch,
  ) => Promise<NotificationRecord | null>
  reviseOpen: (
    user: string,
    dedupeKeys: string[],
    patch: NotificationRevisionPatch,
  ) => Promise<NotificationRecord[]>
  /** Queues a stored push notification for the user's browsers; absent where there is no job queue. */
  enqueuePush?: (user: string, notificationId: string) => Promise<void>
  /** Tells the user's open tabs that their notifications changed; fire-and-forget. */
  ping?: NotificationPing
  now?: () => Date
  logError?: (message: string, error: unknown) => void
}

export interface Notifier {
  /** Stores the notification unless the user's preferences turn the type fully off or the dedupe key was already used. Resolves to the stored row or null. Throws on a database error. */
  raise: (user: string, input: RaiseNotificationInput) => Promise<NotificationRecord | null>
  /** `raise` for hot paths: logs and swallows every error (including a missing user database). */
  raiseBestEffort: (user: string, input: RaiseNotificationInput) => Promise<void>
  /** Updates the given fields of the notification with this dedupe key. Resolves to the row or null when there is none. */
  revise: (
    user: string,
    dedupeKey: string,
    patch: NotificationRevisionPatch,
  ) => Promise<NotificationRecord | null>
  /** `revise` that logs and swallows every error. */
  reviseBestEffort: (user: string, dedupeKey: string, patch: NotificationRevisionPatch) => Promise<void>
  /** Updates the notifications with any of these dedupe keys that still offer actions. Resolves to the revised rows. */
  reviseOpen: (
    user: string,
    dedupeKeys: string[],
    patch: NotificationRevisionPatch,
  ) => Promise<NotificationRecord[]>
}

const validateLink = (link: string | null | undefined): void => {
  if (link != null && (!link.startsWith('/') || link.startsWith('//'))) {
    throw new Error(`Notification link must be an in-app path starting with '/': ${link}`)
  }
}

const validateInput = (input: RaiseNotificationInput): void => {
  if (input.title.trim() === '') throw new Error(`Notification ${input.type} needs a title`)
  validateLink(input.link)
}

export const validateRevision = (patch: NotificationRevisionPatch): void => {
  if (patch.title !== undefined && patch.title.trim() === '') throw new Error('Notification needs a title')
  validateLink(patch.link)
}

export const createNotifier = (deps: NotifierDeps): Notifier => {
  const now = deps.now ?? (() => new Date())
  const logError = deps.logError ?? defaultLogError
  const ping = firePing(deps.ping, logError)

  const queuePush = (user: string, row: NotificationRecord | null): void => {
    const enqueuePush = deps.enqueuePush
    if (enqueuePush == null || row == null || !row.push || row.read_at != null) return
    void Promise.resolve()
      .then(() => enqueuePush(user, row.id))
      .catch((error: unknown) =>
        logError(`⚠️ Failed to queue push of notification ${row.id} for ${user}:`, error),
      )
  }

  const raise = async (user: string, input: RaiseNotificationInput): Promise<NotificationRecord | null> => {
    validateInput(input)
    const fallback = fallbackOf(input.type)
    const preference =
      (await deps.getPreference(user, input.type)) ??
      (fallback == null ? null : await deps.getPreference(user, fallback))
    const defaults = notificationTypeDefaults(input.type)
    const inApp = preference?.in_app ?? defaults.in_app
    const push = preference?.push ?? defaults.push
    if (!inApp && !push) return null

    const row = await deps.insert(user, {
      body: input.body ?? null,
      data: input.data ?? null,
      dedupe_key: input.dedupe_key ?? null,
      in_app: inApp,
      link: input.link ?? null,
      push,
      title: input.title,
      type: input.type,
      actions: input.actions ?? [],
    })
    if (row) {
      ping(user)
      queuePush(user, row)
      const at = now().getTime()
      await deps.prune(
        user,
        new Date(at - READ_RETENTION_DAYS * DAY_MS),
        new Date(at - MAX_RETENTION_DAYS * DAY_MS),
      )
    }
    return row
  }

  const raiseBestEffort = async (user: string, input: RaiseNotificationInput): Promise<void> => {
    try {
      await raise(user, input)
    } catch (error) {
      logError(`⚠️ Failed to raise ${input.type} notification for ${user}:`, error)
    }
  }

  const revise = async (
    user: string,
    dedupeKey: string,
    patch: NotificationRevisionPatch,
  ): Promise<NotificationRecord | null> => {
    validateRevision(patch)
    const row = await deps.revise(user, { dedupe_key: dedupeKey }, patch)
    if (row) ping(user)
    queuePush(user, row)
    return row
  }

  const reviseBestEffort = async (
    user: string,
    dedupeKey: string,
    patch: NotificationRevisionPatch,
  ): Promise<void> => {
    try {
      await revise(user, dedupeKey, patch)
    } catch (error) {
      logError(`⚠️ Failed to revise notification ${dedupeKey} for ${user}:`, error)
    }
  }

  const reviseOpen = async (
    user: string,
    dedupeKeys: string[],
    patch: NotificationRevisionPatch,
  ): Promise<NotificationRecord[]> => {
    validateRevision(patch)
    const rows = await deps.reviseOpen(user, dedupeKeys, patch)
    if (rows.length > 0) ping(user)
    for (const row of rows) queuePush(user, row)
    return rows
  }

  return { raise, raiseBestEffort, revise, reviseBestEffort, reviseOpen }
}

let pushEnqueuer: NotifierDeps['enqueuePush'] | null = null

/** Set once the job queue is up; until then, and without one, nothing is pushed to browsers. */
export const setNotificationPushEnqueuer = (enqueue: NotifierDeps['enqueuePush'] | null): void => {
  pushEnqueuer = enqueue
}

export const notifier: Notifier = createNotifier({
  enqueuePush: async (user, notificationId) => {
    await pushEnqueuer?.(user, notificationId)
  },
  getPreference: (user, type) => getNotificationPreference(user, type),
  ping: (user) => pingNotificationStreams(user),
  insert: (user, input) => insertNotification(user, input),
  prune: (user, readBefore, anyBefore) => pruneNotifications(user, readBefore, anyBefore),
  revise: (user, target, patch) => reviseNotification(user, target, patch),
  reviseOpen: (user, dedupeKeys, patch) => reviseOpenNotifications(user, dedupeKeys, patch),
})

export const serializeNotification = (record: NotificationRecord): Notification => ({
  actions: record.actions,
  body: record.body,
  created_at: record.created_at.toISOString(),
  data: record.data,
  id: record.id,
  in_app: record.in_app,
  link: record.link,
  push: record.push,
  read_at: record.read_at?.toISOString() ?? null,
  title: record.title,
  type: record.type,
})

/** Group by group, then registry order within each. */
const settingsOrder = notificationGroups.flatMap((group) =>
  notificationTypes.filter((type) => notificationTypeInfo[type].group === group),
)

const hasSwitches = (type: NotificationType, isAdmin: boolean): boolean => {
  const { admin_only, always_on } = notificationTypeInfo[type]
  return !always_on && (isAdmin || !admin_only)
}

/** The registry entries this user can configure, joined with their stored switches (or the type's defaults), grouped. */
export const listNotificationTypeSettings = (
  isAdmin: boolean,
  preferences: readonly Pick<NotificationPreferenceRecord, 'in_app' | 'push' | 'type'>[],
): NotificationTypeSetting[] => {
  const byType = new Map(preferences.map((p) => [p.type, p]))
  return settingsOrder
    .filter((type) => hasSwitches(type, isAdmin))
    .map((type) => {
      const info = notificationTypeInfo[type]
      const fallback = fallbackOf(type)
      const stored = byType.get(type) ?? (fallback == null ? undefined : byType.get(fallback))
      const defaults = notificationTypeDefaults(type)
      return {
        admin_only: info.admin_only,
        description: info.description,
        group: info.group,
        group_label: notificationGroupLabels[info.group],
        in_app: stored?.in_app ?? defaults.in_app,
        label: info.label,
        push: stored?.push ?? defaults.push,
        type,
      }
    })
}

/** Whether `type` is a notification type this user can receive and switch on and off. */
export const canConfigureNotificationType = (type: string, isAdmin: boolean): type is NotificationType =>
  isNotificationType(type) && hasSwitches(type, isAdmin)

export interface NotifyAdminsDeps {
  getAdmins: () => Promise<string[]>
  raiseBestEffort: Notifier['raiseBestEffort']
  logError?: (message: string, error: unknown) => void
}

export type NotifyAdminsOfSignupDeps = NotifyAdminsDeps

/** Raises `notice` for every admin but `exclude`. Never throws: an unreadable admin list is only logged. */
const raiseForAdmins = async (
  deps: NotifyAdminsDeps,
  notice: RaiseNotificationInput,
  { about, exclude }: { about: string; exclude?: string },
): Promise<void> => {
  let admins: string[]
  try {
    admins = await deps.getAdmins()
  } catch (error) {
    const logError = deps.logError ?? defaultLogError
    logError(`⚠️ Could not list admins to notify of ${about}:`, error)
    return
  }
  await Promise.all(
    admins.filter((admin) => admin !== exclude).map((admin) => deps.raiseBestEffort(admin, notice)),
  )
}

const signupNotice = (
  username: string,
  notice: { body: string; dedupe_key: string; title: string },
): RaiseNotificationInput => ({
  ...notice,
  data: { username },
  link: `/admin/users/${username}`,
  type: 'admin_signup',
})

/** Best-effort: never throws, whatever fails. The new account itself is never notified. */
export const notifyAdminsOfSignup =
  (deps: NotifyAdminsDeps) =>
  (username: string): Promise<void> =>
    raiseForAdmins(
      deps,
      signupNotice(username, {
        body: `${username} created an account.`,
        dedupe_key: `admin_signup:${username}`,
        title: `New signup: ${username}`,
      }),
      { about: `${username}'s signup`, exclude: username },
    )

/** Best-effort like `notifyAdminsOfSignup`, for a sign-up that left an account nobody can sign in to. */
export const notifyAdminsOfUnfinishedSignup =
  (deps: NotifyAdminsDeps) =>
  (username: string): Promise<void> =>
    raiseForAdmins(
      deps,
      signupNotice(username, {
        body: 'Single sign-on sign-up could not link the identity and rolling back failed; the account was kept and has no way to sign in.',
        dedupe_key: `admin_signup_unfinished:${username}`,
        title: `Sign-up of ${username} needs attention`,
      }),
      { about: `${username}'s signup`, exclude: username },
    )

/** Best-effort. A deleted name stays reserved, so the dedupe key is never reused by another account. */
export const notifyAdminsOfAccountDeletion =
  (deps: NotifyAdminsDeps) =>
  (username: string): Promise<void> =>
    raiseForAdmins(
      deps,
      {
        body: `${username} deleted their account.`,
        data: { username },
        dedupe_key: `admin_account_deleted:${username}`,
        link: '/admin/users',
        title: `Account deleted: ${username}`,
        type: 'admin_account_deleted',
      },
      { about: `${username}'s account deletion`, exclude: username },
    )

const isoDate = (date: Date): string => date.toISOString().slice(0, 10)

/** Best-effort. Keyed on the end date, so a trial that is extended and runs out again notifies again. */
export const notifyAdminsOfTrialExpiry =
  (deps: NotifyAdminsDeps, now: () => Date = () => new Date()) =>
  (username: string, endsAt: Date, readOnlyAt: Date | null): Promise<void> => {
    const readOnly =
      readOnlyAt != null && readOnlyAt.getTime() > now().getTime()
        ? ` The account turns read-only on ${isoDate(readOnlyAt)}.`
        : ' The account is read-only.'
    return raiseForAdmins(
      deps,
      {
        body: `${username}'s free trial ended on ${isoDate(endsAt)} without a payment.${readOnly}`,
        data: { ends_at: endsAt.toISOString(), username },
        dedupe_key: `admin_trial_expired:${username}:${endsAt.toISOString()}`,
        link: `/admin/users/${username}`,
        title: `Trial ended: ${username}`,
        type: 'admin_trial_expired',
      },
      { about: `${username}'s expired trial`, exclude: username },
    )
  }

const importSourceLabels: Record<string, string> = { livsmedelsverket: 'Livsmedelsverket' }

const IMPORT_ERROR_MAX_LENGTH = 200

const importFailedBody = (job: CentralImportJobEntity): string =>
  job.error ? job.error.slice(0, IMPORT_ERROR_MAX_LENGTH) : 'No error was recorded.'

/** A job without `completed_at` is the runner's stand-in for a completion it could not read back. */
const importFinishedBody = (job: CentralImportJobEntity): string =>
  job.completed_at == null
    ? 'The import finished; its counts were not recorded.'
    : `Processed ${job.processed_items} items (${job.skipped_items} skipped).`

/** Best-effort. Every admin hears of it, the one who started the job too: it ran in the background. */
export const notifyAdminsOfImportFinished =
  (deps: NotifyAdminsDeps) =>
  (job: CentralImportJobEntity): Promise<void> => {
    const label = importSourceLabels[job.source] ?? job.source
    const failed = job.status === 'failed'
    return raiseForAdmins(
      deps,
      {
        body: failed ? importFailedBody(job) : importFinishedBody(job),
        data: { job_id: job.id, source: job.source, status: job.status },
        dedupe_key: `import_finished:${job.id}`,
        link: '/admin#shared-food-library',
        title: failed ? `${label} import failed` : `${label} import finished`,
        type: 'import_finished',
      },
      { about: `import job ${job.id}` },
    )
  }

export interface NotificationStore {
  get: (user: string, id: string) => Promise<NotificationRecord | null>
  revise: (user: string, id: string, patch: NotificationRevisionPatch) => Promise<NotificationRecord | null>
  list: (user: string, options: ListNotificationsOptions) => Promise<NotificationPageRow[]>
  countUnread: (user: string) => Promise<number>
  markRead: (user: string, id: string) => Promise<NotificationRecord | null>
  markAllRead: (user: string) => Promise<number>
  listPreferences: (user: string) => Promise<NotificationPreferenceRecord[]>
  upsertPreference: (
    user: string,
    type: string,
    patch: NotificationPreferencePatch,
    start: NotificationPreferenceStart,
  ) => Promise<NotificationPreferenceRecord>
}

/** Pings the user's open tabs after every write that changed a notification, so a second tab's badge follows. */
export const withNotificationPing = (
  store: NotificationStore,
  ping: NotificationPing,
  logError: LogError = defaultLogError,
): NotificationStore => {
  const fire = firePing(ping, logError)
  return {
    ...store,
    markAllRead: async (user) => {
      const updated = await store.markAllRead(user)
      if (updated > 0) fire(user)
      return updated
    },
    markRead: async (user, id) => {
      const record = await store.markRead(user, id)
      if (record) fire(user)
      return record
    },
    revise: async (user, id, patch) => {
      const record = await store.revise(user, id, patch)
      if (record) fire(user)
      return record
    },
  }
}

/**
 * Wraps a write outside the store that marks notifications read and resolves to how many rows it
 * changed, so it pings the user's open tabs like the store's own writes do.
 */
export const pingWhenMarkedRead =
  <Args extends unknown[]>(
    markRead: (user: string, ...args: Args) => Promise<number>,
    ping: NotificationPing = pingNotificationStreams,
    logError: LogError = defaultLogError,
  ) =>
  async (user: string, ...args: Args): Promise<number> => {
    const updated = await markRead(user, ...args)
    if (updated > 0) firePing(ping, logError)(user)
    return updated
  }

/** Resolved at call time, so importing this module never touches the db module's bindings. */
export const notificationStore: NotificationStore = withNotificationPing(
  {
    countUnread: (user) => countUnreadNotifications(user),
    get: (user, id) => getNotificationById(user, id),
    list: (user, options) => listNotifications(user, options),
    listPreferences: (user) => listNotificationPreferences(user),
    markAllRead: (user) => markAllNotificationsRead(user),
    markRead: (user, id) => markNotificationRead(user, id),
    revise: (user, id, patch) => reviseNotification(user, { id }, patch),
    upsertPreference: (user, type, patch, start) => upsertNotificationPreference(user, type, patch, start),
  },
  pingNotificationStreams,
)

export type NotificationsPage = Required<
  Pick<NotificationsResponse, 'next_cursor' | 'notifications' | 'unread_count'>
>

/** The first page holds those that come first on top of its `limit`, and no other page repeats them. */
export const listNotificationsPage = async (
  store: NotificationStore,
  user: string,
  params: Pick<NotificationsQuery, 'after' | 'cursor' | 'ids' | 'push_only' | 'unread_only'> & {
    limit: number
  },
): Promise<NotificationsPage> => {
  const cursor = decodeKeysetCursor(params.cursor)
  const ids = params.ids?.split(',')
  const filters = {
    after: params.after === undefined ? undefined : new Date(params.after),
    push_only: params.push_only,
    unread_only: params.unread_only,
  }
  const [first, rows, unreadCount] = await Promise.all([
    cursor || ids ? [] : store.list(user, { ...filters, comes_first: true, limit: null }),
    store.list(user, {
      ...filters,
      before: cursor && { created_at: cursor.ts, id: cursor.id },
      comes_first: ids ? undefined : false,
      ids,
      limit: params.limit + 1,
    }),
    store.countUnread(user),
  ])
  const hasMore = rows.length > params.limit
  const page = hasMore ? rows.slice(0, params.limit) : rows
  const last = page[page.length - 1]
  return {
    next_cursor: hasMore && last ? encodeKeysetCursor(last.cursor_ts, last.id) : null,
    notifications: [...first, ...page].map(serializeNotification),
    unread_count: unreadCount,
  }
}

export const getNotificationTypeSettings = async (
  store: NotificationStore,
  user: string,
  isAdmin: boolean,
): Promise<NotificationTypeSetting[]> =>
  listNotificationTypeSettings(isAdmin, await store.listPreferences(user))

/** Null when `type` is not one this user can configure. */
export const setNotificationTypePreference = async (
  store: NotificationStore,
  user: string,
  type: string,
  isAdmin: boolean,
  patch: NotificationPreferencePatch,
): Promise<NotificationTypeSetting | null> => {
  if (!canConfigureNotificationType(type, isAdmin)) return null
  const stored = await store.upsertPreference(user, type, patch, {
    defaults: notificationTypeDefaults(type),
    from_type: fallbackOf(type),
  })
  return listNotificationTypeSettings(isAdmin, [stored]).find((setting) => setting.type === type) ?? null
}
