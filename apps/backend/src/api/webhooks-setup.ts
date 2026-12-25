/**
 * Webhook integrations: Strava push (always-on when stravaQueue available),
 * Oura push (admin-configurable), Withings notifications, Wahoo events and the Garmin Developer Program push. Returns post-listen callbacks that need to
 * run after `httpd.listen()` so the server is reachable when external
 * verification requests arrive.
 */
import type { Express } from 'express'

import { urlencoded } from 'express'

import type { GarminOAuthClient } from '../integrations/garmin/oauth-client.ts'
import type { GarminLifecycleDeps, GarminLifecycleJob } from '../integrations/garmin/push-lifecycle.ts'
import type { GarminPushJob, GarminPushProcessDeps } from '../integrations/garmin/push.ts'
import type { ouraClient } from '../integrations/oura/client.ts'
import type { OuraDataType } from '../integrations/oura/sync.ts'
import type { WahooWebhookImportDeps } from '../integrations/wahoo/sync.ts'
import type { WithingsClient } from '../integrations/withings/client.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { ActivityNotifier } from '../services/deduction-queue.ts'
import type { GarminPushQueue } from '../services/garmin-push-queue.ts'
import type { OuraWebhookManager } from '../services/oura-webhook-manager.ts'
import type { StravaQueue } from '../services/strava-queue.ts'

import {
  findActivityByGarminActivityId,
  getRawRecordsByExternalIds,
  insertRawRecords,
  insertTimeSeries,
  markActivityDetailSynced,
  queryRawRecords,
  softDeleteActivityByExternalId,
  updateOAuthTokenScopes,
  upsertOAuthToken,
  upsertSyncState,
} from '../db/index.ts'
import { GARMIN_OAUTH_PROVIDER } from '../integrations/garmin/oauth-status.ts'
import {
  defaultGarminProcessDeps,
  processActivityFit,
  processGarminData,
} from '../integrations/garmin/process.ts'
import { downloadGarminFile, syncPushedActivityFile } from '../integrations/garmin/push-activity-file.ts'
import { processGarminLifecycleJob } from '../integrations/garmin/push-lifecycle.ts'
import { createGarminPushRouter } from '../integrations/garmin/push-router.ts'
import {
  garminPushRecordType,
  garminPushToken,
  processGarminPushJob,
  receiveGarminPush,
} from '../integrations/garmin/push.ts'
import { syncOuraDataType } from '../integrations/oura/sync.ts'
import { createStravaWebhookRouter } from '../integrations/strava/webhook-router.ts'
import {
  stravaWebhookCallbackUrl,
  stravaWebhookPathToken,
  stravaWebhookVerifyToken,
} from '../integrations/strava/webhook-secrets.ts'
import { importWahooWebhookWorkout } from '../integrations/wahoo/sync.ts'
import { createWahooWebhookRouter } from '../integrations/wahoo/webhook-router.ts'
import {
  createWithingsWebhookRouter,
  type WithingsWebhookRouter,
} from '../integrations/withings/webhook-router.ts'
import { auditError, auditInfo, auditWarn } from '../services/audit-log.ts'
import { createOuraWebhookManager } from '../services/oura-webhook-manager.ts'
import { getSettings } from '../services/settings.ts'
import { createStravaWebhookManager } from '../services/strava-webhook-manager.ts'
import { syncWithingsForUser } from '../services/withings-sync.ts'

type OuraClient = ReturnType<typeof ouraClient>
type StravaCredentialGetter = () => Promise<{ clientId: string; clientSecret: string }>

interface StravaWebhookSetupDeps {
  httpd: Express
  apiBaseUrl: string
  sessionSecret: string
  centralDb: CentralDb
  stravaQueue: StravaQueue
  getStravaCredentials: StravaCredentialGetter
  /** Events for a read-only account are acknowledged but not processed. */
  isReadOnly?: (user: string) => Promise<boolean>
}

/**
 * Mount the Strava webhook router and return a post-listen callback that
 * ensures the Strava webhook subscription exists. The callback must run after
 * `httpd.listen()` so Strava's GET verification request can reach us.
 */
export const setupStravaWebhook = ({
  httpd,
  apiBaseUrl,
  sessionSecret,
  centralDb,
  stravaQueue,
  getStravaCredentials,
  isReadOnly = async () => false,
}: StravaWebhookSetupDeps): (() => Promise<void>) => {
  const verifyToken = stravaWebhookVerifyToken(sessionSecret)
  let expectedSubscriptionId: () => number | undefined = () => undefined

  httpd.use(
    '/webhooks/strava',
    createStravaWebhookRouter({
      enqueueActivityFetch: async (user, activityId, priority) => {
        if (await isReadOnly(user)) return
        await stravaQueue.enqueueActivityFetch(user, activityId, priority)
      },
      getUsernameByStravaAthleteId: (stravaAthleteId) =>
        centralDb.getUsernameByStravaAthleteId(stravaAthleteId),
      handleDeauthorization: async (stravaAthleteId) => {
        const username = await centralDb.getUsernameByStravaAthleteId(stravaAthleteId)
        if (username) {
          await upsertOAuthToken(username, { access_token: '', provider: 'strava' })
          await centralDb.deleteStravaAthleteMapping(stravaAthleteId)
          auditInfo(username, 'auth', '🏃 Strava: deauthorized via webhook')
        }
      },
      softDeleteStravaActivity: async (user, stravaActivityId) => {
        if (await isReadOnly(user)) return
        await softDeleteActivityByExternalId(user, 'strava', `strava-activity-${stravaActivityId}`)
      },
      expectedSubscriptionId: () => expectedSubscriptionId(),
      pathToken: stravaWebhookPathToken(sessionSecret),
      verifyToken,
    }),
  )

  return () =>
    getStravaCredentials()
      .then(({ clientId, clientSecret }) => {
        const stravaWebhookMgr = createStravaWebhookManager({
          callbackUrl: stravaWebhookCallbackUrl(apiBaseUrl, sessionSecret),
          clientId,
          clientSecret,
          verifyToken,
        })
        expectedSubscriptionId = stravaWebhookMgr.subscriptionId
        return stravaWebhookMgr.ensureSubscription()
      })
      .catch((error) => {
        console.warn(
          '⚠️ Strava webhook subscription setup failed:',
          error instanceof Error ? error.message : error,
        )
      })
}

interface OuraWebhookSetupDeps {
  httpd: Express
  apiBaseUrl: string
  centralDb: CentralDb
  oura: OuraClient
  getOuraCredentials: () => Promise<{ clientId: string; clientSecret: string }>
  /** Events for a read-only account are acknowledged but not processed. */
  isReadOnly?: (user: string) => Promise<boolean>
}

/**
 * Mount the Oura webhook proxy handler and return the manager. Caller is
 * expected to enable the subscription if previously enabled and the host
 * supports it (this is async + needs central-DB access, so we don't do it
 * automatically).
 */
export const setupOuraWebhook = async ({
  httpd,
  apiBaseUrl,
  centralDb,
  oura,
  getOuraCredentials,
  isReadOnly = async () => false,
}: OuraWebhookSetupDeps): Promise<OuraWebhookManager> => {
  const syncOuraDataTypeForUser = async (username: string, dataType: OuraDataType) => {
    if (await isReadOnly(username)) return
    const accessToken = await oura.getAccessToken(username)
    await syncOuraDataType(username, oura, dataType, accessToken)
  }

  const ouraWebhookManager: OuraWebhookManager = createOuraWebhookManager({
    apiBaseUrl,
    centralDb,
    getCredentials: getOuraCredentials,
    syncOuraDataTypeForUser,
  })

  // Mount proxy handler (delegates to inner router when enabled, 404 when disabled)
  httpd.use('/webhooks/oura', (req, res, next) => ouraWebhookManager.handleWebhookRequest(req, res, next))

  const ouraWebhookEnabled = await centralDb.getOuraWebhookEnabled()
  if (ouraWebhookEnabled && (await ouraWebhookManager.canEnable())) {
    try {
      await ouraWebhookManager.enable()
    } catch (error) {
      console.error('Oura webhook: failed to enable on startup:', error)
    }
  }

  return ouraWebhookManager
}

interface GarminPushProcessSetupDeps {
  garminOAuth: GarminOAuthClient
  isReadOnly?: (user: string) => Promise<boolean>
  onActivitySynced: ActivityNotifier
  onActivityDetailSynced: (user: string, activityId: string) => void
  onTrackWritten: (user: string, activityId: string) => void
}

/** The pull's raw records hold the pull's shapes: the push stores its own and never overwrites them. */
const pushProcessDeps = { ...defaultGarminProcessDeps, insertRawRecord: async () => {} }

/** The worker of the Garmin push queue: processes the stored records a job names. */
export const createGarminPushProcessor = ({
  garminOAuth,
  isReadOnly = async () => false,
  onActivitySynced,
  onActivityDetailSynced,
  onTrackWritten,
}: GarminPushProcessSetupDeps): ((job: GarminPushJob) => Promise<void>) => {
  const fileDeps = {
    auditError,
    auditInfo,
    auditWarn,
    download: (url: string, accessToken: string) => downloadGarminFile(url, accessToken),
    findActivityByGarminActivityId,
    getAccessToken: (user: string) => garminOAuth.getAccessToken(user),
    getFileNotice: async (user: string, garminActivityId: number) => {
      const { rows } = await queryRawRecords(user, {
        external_id: `file-${garminActivityId}-fit`,
        limit: 1,
        record_type: garminPushRecordType('activityFiles'),
        source: 'garmin',
      })
      return rows[0]?.data ?? null
    },
    markActivityDetailSynced,
    onDetailSynced: onActivityDetailSynced,
    onTrackWritten,
    processActivityFit,
  }
  const deps: GarminPushProcessDeps = {
    auditError,
    getDisabledDataTypes: async (user) => (await getSettings(user)).garmin_disabled_data_types ?? [],
    getPushRecords: (user, recordType, externalIds) =>
      getRawRecordsByExternalIds(user, 'garmin', recordType, externalIds),
    insertTimeSeries,
    isReadOnly,
    now: () => new Date(),
    onActivitySynced: (user, start, end) => onActivitySynced(user, '*', start, end),
    processGarminData: (user, dataType, data) => processGarminData(user, dataType, data, pushProcessDeps),
    syncActivityFile: (user, garminActivityId) => syncPushedActivityFile(fileDeps, user, garminActivityId),
    upsertSyncState,
  }
  return (job) => processGarminPushJob(deps, job)
}

export const createGarminLifecycleProcessor = ({
  centralDb,
  garminOAuth,
}: {
  centralDb: CentralDb
  garminOAuth: GarminOAuthClient
}): ((job: GarminLifecycleJob) => Promise<void>) => {
  const deps: GarminLifecycleDeps = {
    auditInfo,
    auditWarn,
    currentPermissions: (user) => garminOAuth.currentPermissions(user),
    forgetGrant: (user) => garminOAuth.forget(user),
    getGarminUserIdByUsername: (user) => centralDb.getGarminUserIdByUsername(user),
    probeGrant: (user) => garminOAuth.probeGrant(user),
    updateGrantScopes: (user, scopes) => updateOAuthTokenScopes(user, GARMIN_OAUTH_PROVIDER, scopes),
  }
  return (job) => processGarminLifecycleJob(deps, job)
}

interface GarminPushSetupDeps {
  httpd: Express
  sessionSecret: string
  centralDb: CentralDb
  pushQueue: GarminPushQueue
  /** Pushes for a read-only account are acknowledged but not stored. */
  isReadOnly?: (user: string) => Promise<boolean>
}

/** Mounts the endpoint Garmin pushes every summary type to (`garminPushUrl`). */
export const setupGarminPush = ({
  httpd,
  sessionSecret,
  centralDb,
  pushQueue,
  isReadOnly = async () => false,
}: GarminPushSetupDeps): void => {
  const pushToken = garminPushToken(sessionSecret)

  httpd.use(
    '/webhooks/garmin',
    createGarminPushRouter({
      logError: (message) => console.error(message),
      receive: (request) =>
        receiveGarminPush(
          {
            auditInfo,
            enqueueLifecycle: (job) => pushQueue.enqueueLifecycle(job),
            enqueuePush: (job) => pushQueue.enqueue(job),
            getClientId: () => centralDb.getServerSetting('garmin_client_id'),
            getDisabledDataTypes: async (user) => (await getSettings(user)).garmin_disabled_data_types ?? [],
            getUsernameByGarminUserId: (garminUserId) => centralDb.getUsernameByGarminUserId(garminUserId),
            insertRawRecords,
            isReadOnly,
            logWarn: (message) => console.warn(message),
            now: () => new Date(),
            pushToken,
          },
          request,
        ),
    }),
  )
}

interface WithingsWebhookSetupDeps {
  httpd: Express
  centralDb: CentralDb
  withings: WithingsClient
  onActivitySynced: ActivityNotifier
  /** Notifications for a read-only account are acknowledged but not acted on. */
  isReadOnly?: (user: string) => Promise<boolean>
}

/** Mounts the endpoint Withings sends data notifications to (`withingsNotifyUrl`), with its form parser. */
export const setupWithingsWebhook = ({
  httpd,
  centralDb,
  withings,
  onActivitySynced,
  isReadOnly = async () => false,
}: WithingsWebhookSetupDeps): WithingsWebhookRouter => {
  const router = createWithingsWebhookRouter({
    getUsernameByWithingsUserId: (withingsUserId) => centralDb.getUsernameByWithingsUserId(withingsUserId),
    isValidToken: (username, token) => withings.isNotifyTokenValid(username, token),
    shouldSync: async (username) => !(await isReadOnly(username)),
    syncWithingsForUser: async (username, notifiedWindow) => {
      await syncWithingsForUser(username, withings, { notifiedWindow }, onActivitySynced)
    },
    verifyWithingsGrant: async (username) => {
      const outcome = await withings.verifyGrant(username)
      auditInfo(username, 'auth', `Withings grant checked after an unlink notice: ${outcome}`)
    },
  })
  httpd.use('/webhooks/withings', urlencoded({ extended: false, limit: '16kb' }), router)
  return router
}

interface WahooWebhookSetupDeps {
  httpd: Express
  centralDb: CentralDb
  importDeps: WahooWebhookImportDeps
  /** Events for a read-only account are acknowledged but not imported. */
  isReadOnly?: (user: string) => Promise<boolean>
}

/** Mounts the endpoint Wahoo sends webhook events to; its JSON body parser is mounted ahead of the global one. */
export const setupWahooWebhook = ({
  httpd,
  centralDb,
  importDeps,
  isReadOnly = async () => false,
}: WahooWebhookSetupDeps): void => {
  httpd.use(
    '/webhooks/wahoo',
    createWahooWebhookRouter({
      getUsernameByWahooUserId: (wahooUserId) => centralDb.getUsernameByWahooUserId(wahooUserId),
      getWebhookToken: () => centralDb.getServerSetting('wahoo_webhook_token'),
      importWorkout: async (username, workout) => {
        if (await isReadOnly(username)) return 'ignored'
        return importWahooWebhookWorkout(username, workout, importDeps)
      },
    }),
  )
}
