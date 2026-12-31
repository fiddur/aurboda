import { integrateFederation } from '@fedify/express'
import axios from 'axios'
import cors from 'cors'
import express, { json, type NextFunction, type Request, type Response } from 'express'
import { Client } from 'pg'

import type { FeedPostRecord, ScrobblePageParams, WahooWorkoutOutcome } from './db/index.ts'
import type { FeedDeliver } from './routes/feed-router.ts'
import type { ArticleMentionDeps } from './services/article-mentions.ts'

import { unhandledErrorAudit } from './api/audit-body.ts'
import { accountSignupDeps, isValidUsername, registerAuthRoutes } from './api/auth-routes.ts'
import { gateFederation } from './api/federation-gate.ts'
import { createAdminMiddleware, createAuditLogMiddleware, createAuthMiddleware } from './api/middleware.ts'
import { noSniff } from './api/nosniff-header.ts'
import { registerOAuthRoutes } from './api/oauth-routes.ts'
import {
  bearerAccount,
  createClientIp,
  createRateLimits,
  mountRateLimits,
  trustProxySetting,
} from './api/rate-limit-middleware.ts'
import { mountRestRouters, postChartDeps } from './api/rest-routes.ts'
import { robotsNoindex } from './api/robots-header.ts'
import { createScopedAuth } from './api/scoped-auth.ts'
import { mountSyncRouter } from './api/sync-setup.ts'
import { createUsageMiddleware } from './api/usage-middleware.ts'
import {
  createGarminLifecycleProcessor,
  createGarminPushProcessor,
  setupGarminPush,
  setupOuraWebhook,
  setupStravaWebhook,
  setupWahooWebhook,
  setupWithingsWebhook,
} from './api/webhooks-setup.ts'
import { createAuth } from './auth.ts'
import { closeAllUserPools, dropUserDb, getDbForUser } from './db/connection.ts'
import { getLargestTables, getUserDatabaseSizes } from './db/database-sizes.ts'
import {
  asksForPassword,
  createChallengePost,
  emitLiveNotify,
  expandAncestorTypes,
  getDeductionRulesByIds,
  getDetectedLocationById,
  getAllSyncStates,
  getEarliestRawRecordTime,
  getOAuthToken,
  setSyncHistory,
  getEnabledDeductionRules,
  getFeedTombstone,
  getNamedLocations,
  getScrobblePage,
  getScrobbleSpan,
  insertActivities,
  insertActivity,
  insertLocation,
  insertLocations,
  insertPlace,
  findActivityByExternalId,
  findLiveUploadUrl,
  insertRawRecord,
  insertTimeSeries,
  isInvalidPasswordError,
  listChallengeMembers,
  listChallengesAwaitingFinishNotice,
  listChallengesAwaitingResult,
  listParticipationsAwaitingFinishNotice,
  listRawRecordKeysReceivedSince,
  listPublicFeedPosts,
  listReplyUncheckedEntries,
  listUnenrichedAurbodaEntries,
  listUserNames,
  loginToUserDb,
  setUserPassword,
  userExists,
  getWebAuthnCredentialsForUser,
  markChallengeFinishNotified,
  markChallengeResultPublished,
  markEnrichTransientFailure,
  markParticipationFinishNotified,
  migrateAllUsers,
  openLiveChannel,
  pruneDeductionRuleRuns,
  pruneDeletedNotes,
  pruneDeletedPeople,
  pruneSyncedOutboundSync,
  purgeDeletedCheckIns,
  purgeDeletedTestRuns,
  rederiveHealthConnectEventsOnce,
  rematerializeDayRowsOnce,
  rematerializeSupersededOnce,
  removeFeedFollowersOnHost,
  resolveOrCreateActivityType,
  retireSingleLiftTypes,
  markTimelineEntryReplyChecked,
  setTimelineEntryReplyInfo,
  setTimelineEntryStructured,
  softDeleteActivitiesCoveredBy,
  softDeleteSupersededLocations,
  spendUploadUrl,
  splitSleepAsAndroidSleepsOnce,
  updateChallengeParticipationSnapshot,
  updateDetectedLocation,
  upsertActivityTrack,
  upsertSyncState,
  clearSyncAuthFailures,
  deleteContactAddressbooks,
  deleteContactLink,
  deleteNextcloudConnection,
  deleteNextcloudFilesSeen,
  deleteNextcloudFilesSeenBelow,
  deleteNextcloudLogin,
  getDropboxFolder,
  getNextcloudCalendars,
  getNextcloudConnection,
  getNextcloudFilesFolder,
  getNextcloudLogin,
  listContactAddressbooks,
  listContactLinks,
  listNextcloudFilesSeen,
  listPeople,
  markNextcloudFileSeen,
  setContactAddressbookError,
  setContactAddressbookSynced,
  setContactLinkMissing,
  setNextcloudCalendarError,
  setNextcloudCalendars,
  setNextcloudCalendarSynced,
  setNextcloudConnection,
  setNextcloudFilesFolder,
  setNextcloudLogin,
  setDropboxAccountEmail,
  setDropboxCursor,
  setDropboxFolderPath,
  getSyncState as getProviderSyncState,
  deleteWahooHistory,
  getWahooHistory,
  getWahooWorkouts,
  setWahooHistory,
  setWahooWorkoutOutcome,
} from './db/index.ts'
import { errorResponseBody, httpError, isHttpError } from './http-error.ts'
import { dropboxClient } from './integrations/dropbox/client.ts'
import { syncDropboxFolder } from './integrations/dropbox/sync.ts'
import { garminBackfill } from './integrations/garmin/backfill.ts'
import { garminClient } from './integrations/garmin/client.ts'
import { setGarminFollowedZonesChanged } from './integrations/garmin/hr-zones-store.ts'
import { defaultGarminKeyReminderDeps, remindGarminKey } from './integrations/garmin/key-reminder.ts'
import { garminOAuthClient } from './integrations/garmin/oauth-client.ts'
import { garminPersonalClient } from './integrations/garmin/personal-client.ts'
import { garminDataTypes } from './integrations/garmin/process.ts'
import { garminPushBodyParser } from './integrations/garmin/push-router.ts'
import { garminPushToken, garminPushUrl } from './integrations/garmin/push.ts'
import {
  chooseGarminSource,
  garminRoutedClient,
  getGarminConnections,
  hasGarminConnection,
} from './integrations/garmin/source.ts'
import { syncGarminDataTypeAutomatically } from './integrations/garmin/sync.ts'
import { gravlClient } from './integrations/gravl/client.ts'
import { enrichGravlWorkout } from './integrations/gravl/sync.ts'
import { createHealthBridgeIngestDeps } from './integrations/health-bridge/ingest-deps.ts'
import {
  createHealthBridgeRouter,
  healthBridgeBatchBodyErrors,
  healthBridgeProtocolBodyErrors,
} from './integrations/health-bridge/router.ts'
import { homeAssistantClient, homeAssistantReachability } from './integrations/home-assistant/client.ts'
import {
  defaultHomeAssistantSyncDeps,
  syncHomeAssistantLocations,
} from './integrations/home-assistant/sync.ts'
import { calendarAllowsPrivateAddresses, createFetchIcs } from './integrations/ical/fetch.ts'
import { storeCalendarFeed } from './integrations/ical/sync.ts'
import { createNextcloudClient } from './integrations/nextcloud/client.ts'
import { NEXTCLOUD_PROVIDER, syncNextcloudCalendars } from './integrations/nextcloud/sync.ts'
import { defaultWeatherSyncDeps, syncWeather } from './integrations/open-meteo/sync.ts'
import { ouraClient, type OuraCredentialGetter } from './integrations/oura/client.ts'
import { ouraWebhookBodyParser } from './integrations/oura/webhook-signature.ts'
import { createOwnTracksRouter } from './integrations/owntracks/router.ts'
import { createAudioscrobblerRouter } from './integrations/scrobble-receiver/audioscrobbler-router.ts'
import { createListenBrainzRouter } from './integrations/scrobble-receiver/listenbrainz-router.ts'
import { stravaClient } from './integrations/strava/client.ts'
import { stravaWebhookBodyParser } from './integrations/strava/webhook-router.ts'
import { stravaWebhookPathToken } from './integrations/strava/webhook-secrets.ts'
import { WAHOO_PROVIDER, wahooClient } from './integrations/wahoo/client.ts'
import { createWahooAppHold, syncWahooWorkouts, WAHOO_DATA_TYPE } from './integrations/wahoo/sync.ts'
import { withingsClient } from './integrations/withings/client.ts'
import { createMcpRouter } from './mcp.ts'
import { createActorAcceptNormalizer, createActorHtmlRouter } from './routes/actor-html-router.ts'
import {
  createChallengeThreadFederationRouter,
  createSignedActorOf,
} from './routes/challenge-thread-federation-router.ts'
import { createFeedTombstoneRouter } from './routes/feed-tombstone-router.ts'
import { createMastodonApiRouter } from './routes/mastodon-api-router.ts'
import { createOAuthAppsRouter } from './routes/oauth-apps-router.ts'
import { createOAuthRouter } from './routes/oauth-router.ts'
import { createUploadRouter } from './routes/uploads-router.ts'
import {
  androidApkKeyHashOrigin,
  OFFICIAL_ANDROID_PACKAGE,
  resolveAndroidFingerprints,
} from './routes/well-known-router.ts'
import { createAccountDeleter } from './services/account-deletion.ts'
import { type AccountEmailDeps, startVerification } from './services/account-email.ts'
import { createAccountGate, gateSyncProvider, safeIsReadOnly, safeRefusal } from './services/account-gate.ts'
import { backfillAccounts, createAccountPlans, readBillingSettings } from './services/account-plan.ts'
import { createAccountRecovery } from './services/account-recovery.ts'
import { createAccount, isUsernameTaken } from './services/account-signup.ts'
import { stopOverdueTimers } from './services/activity-timers.ts'
import {
  deliverFeedArticlePost,
  deliverFeedArticleUpdate,
  deliverFeedChallengePost,
  deliverFeedChallengeUpdate,
  deliverFeedDashboardPost,
  deliverFeedDashboardUpdate,
  deliverFeedDelete,
  deliverFeedExercisePost,
  deliverFeedExerciseUpdate,
  deliverFeedPost,
  deliverFeedReplyPost,
  deliverFeedReplyUpdate,
  deliverFeedTextPost,
  deliverFeedTextUpdate,
  deliverFeedUpdate,
  createThreadPush,
  createThreadSignal,
  deliverQuoteStampDeletes,
  revokeQuoteStamps,
  toDeliverableArticle,
  toDeliverableChallenge,
  toDeliverableDashboard,
  toDeliverableExercise,
  toDeliverableReply,
  toDeliverableText,
} from './services/activitypub/deliver.ts'
import { federationDelivery } from './services/activitypub/delivery-queue.ts'
import {
  buildActorPerson,
  createFeedFederation,
  deliverActorDelete,
  deliverActorUpdate,
} from './services/activitypub/federation.ts'
import { createLocalBoostCardHolders } from './services/activitypub/local-card-holders.ts'
import { configureFederationLogging } from './services/activitypub/logging.ts'
import { createPostUpdateResender, deliverPostUpdate } from './services/activitypub/post-update-resend.ts'
import {
  federationAllowsPrivateAddresses,
  warnOfRefusedOwnOrigin,
} from './services/activitypub/private-addresses.ts'
import { createTimelineBackfiller } from './services/activitypub/timeline-backfill.ts'
import { createAurbodaEnrichAttempt } from './services/activitypub/timeline-enrich.ts'
import { createAdminAudit } from './services/admin-audit.ts'
import { createAdminUsers } from './services/admin-users.ts'
import { readAndroidApp } from './services/android-app.ts'
import { clearApiTokenNotice, createApiTokenExpiryScheduler } from './services/api-token-expiry.ts'
import { createApiTokenAuth } from './services/api-tokens.ts'
import { appVersion } from './services/app-version.ts'
import { defaultArchiveImportDeps } from './services/archive-imports/index.ts'
import { serverSideActivityFileImports } from './services/archive-imports/server-side.ts'
import { createArticlePreviewer } from './services/article-preview.ts'
import { createAuditLogPruneQueue } from './services/audit-log-prune-queue.ts'
import { auditError, auditInfo, auditLog, auditWarn, pruneAuditLog } from './services/audit-log.ts'
import { autoshareSkipDeps, createAutoshareDeps } from './services/autoshare-deps.ts'
import { type AutoshareQueue, createAutoshareQueue } from './services/autoshare-queue.ts'
import { autosharePendingSkipHandler, skipAutoshare } from './services/autoshare-skip.ts'
import { announceAutoshareWindow, evaluateAutoshareWindow } from './services/autoshare.ts'
import { backfillMealFoodItemNames } from './services/backfill-meal-food-item-names.ts'
import { createAdminSay, createBearerUser } from './services/bearer-user.ts'
import { triggerCalorieComputation } from './services/calorie-computation.ts'
import { createCalorieQueue, type CalorieQueue } from './services/calorie-queue.ts'
import { closeCentralDb, getCentralDb, initializeCentralDb } from './services/central-db.ts'
import { createChallengeDiscovery, defaultChallengeDiscoveryDeps } from './services/challenge-discovery.ts'
import { leaveAllChallenges } from './services/challenge-federation.ts'
import {
  notifyFinishedParticipations,
  notifyHostedChallengeFinished,
} from './services/challenge-notifications.ts'
import { createChallengeResultsQueue } from './services/challenge-results-queue.ts'
import { publishFinishedChallengeResults } from './services/challenge-results.ts'
import { getChallengeStandings } from './services/challenge-standings.ts'
import {
  createSignedThreadFetch,
  createThreadDeps,
  type ThreadFederation,
} from './services/challenge-thread-remote.ts'
import { syncThreadEntryForPost } from './services/challenge-thread.ts'
import { announcedChallengeUrls } from './services/challenge-updates-switch.ts'
import { createChallengeUpdatesDeps, postChallengeUpdates } from './services/challenge-updates.ts'
import { announceChangelog, readChangelogFile } from './services/changelog.ts'
import { checkInDueActionHandlers } from './services/check-in-actions.ts'
import { type CheckInDeps, checkInDeps, raiseDueCheckIns } from './services/check-ins.ts'
import { refreshComputedMetrics } from './services/computed-metrics-refresh.ts'
import { createConfirmationWait } from './services/confirmation-wait.ts'
import { linkContact, syncLinkedPerson } from './services/contact-sync.ts'
import { createDeadServerSweepQueue } from './services/dead-server-sweep.ts'
import { createDefaultEngineDeps } from './services/deduction-deps.ts'
import { buildFullWindow, evaluateAllRules } from './services/deduction-engine.ts'
import {
  type ActivityNotifier,
  createDeductionQueue,
  type DeductionQueue,
} from './services/deduction-queue.ts'
import { removeRuleActivities } from './services/deduction-rule-activities.ts'
import { createDeletedUsers } from './services/deleted-users.ts'
import { createDetectionTrigger, type DetectionTrigger } from './services/detection-trigger.ts'
import { runDetectionForUser } from './services/detection-worker.ts'
import { createDropboxService } from './services/dropbox.ts'
import { emailChangedNoticeEmail } from './services/email-templates.ts'
import { createMailer } from './services/email.ts'
import { createDumpExporter, createDumpLinkIssuer } from './services/export-dump.ts'
import { createExportTokens } from './services/export-token.ts'
import { reconcileExportedSharedFoodItems } from './services/exported-shared-food.ts'
import { withoutParticipantsDelivery } from './services/feed-deliver-guard.ts'
import { createReactionActions, createReplyPublisher } from './services/feed-reactions.ts'
import {
  createFeedRefreshDeps,
  createFeedRefreshWindowDeps,
  refreshChangedSharesInWindow,
  refreshFeedPostsForActivity,
} from './services/feed-refresh.ts'
import { createFediverseResolver } from './services/feed-resolve.ts'
import { configureStructuredChallenge } from './services/feed-structured-challenge.ts'
import { expandFeedActivityWindow, resolveFeedActivity } from './services/feed.ts'
import { defaultFfmiMetricsDeps } from './services/ffmi-metrics/deps.ts'
import { refreshFfmiMetrics } from './services/ffmi-metrics/refresh.ts'
import { defaultFitnessScoreMetricDeps } from './services/fitness-score-metrics/deps.ts'
import { refreshFitnessScoreMetric } from './services/fitness-score-metrics/refresh.ts'
import {
  approveFollower,
  type FollowerActions,
  rejectFollower,
  serializeFollower,
} from './services/followers.ts'
import {
  type FollowActions,
  followActor,
  followTag,
  resolveActorHandle,
  unfollowActor,
  unfollowTag,
} from './services/following.ts'
import {
  createGarminPushQueue,
  type GarminPushQueue,
  inProcessGarminPushQueue,
  reprocessGarminPushes,
} from './services/garmin-push-queue.ts'
import { createGeocodeQueue } from './services/geocode-queue.ts'
import {
  defaultGoalStreakNotificationDeps,
  raiseGoalOutOfRangeNotifications,
  raiseGoalStreakNotifications,
} from './services/goal-streak-notifications.ts'
import { createGuardedFetch } from './services/guarded-fetch.ts'
import {
  defaultHealthConnectStreamAlertDeps,
  raiseHealthConnectStreamAlerts,
} from './services/health-connect-stream-alerts.ts'
import { createInvitationAuth, readInvitationsCancelledAt } from './services/invitation.ts'
import { createJoinedChallengeDeps, readRemoteHost } from './services/joined-challenge.ts'
import { fetchLinkCard } from './services/link-cards/fetch-card.ts'
import { configureLinkCards, createLinkCards, LINK_CARD_RETENTION_MS } from './services/link-cards/index.ts'
import { createLiveHub } from './services/live-hub.ts'
import { getLastFixBefore, getPlaceVisits, type NamedLocationsChanged } from './services/locations.ts'
import { createLoginMethodCounter } from './services/login-methods.ts'
import { createLoginNext } from './services/login-next.ts'
import { createStatusDeps } from './services/mastodon/statuses.ts'
import { createNextcloudContactsService } from './services/nextcloud-contacts.ts'
import { createNextcloudFilesService } from './services/nextcloud-files.ts'
import { createNextcloudService, runParts } from './services/nextcloud.ts'
import { runNotificationAction } from './services/notification-actions.ts'
import {
  notificationStore,
  notifier,
  notifyAdminsOfAccountDeletion,
  notifyAdminsOfTrialExpiry,
  notifyAdminsOfUnfinishedSignup,
  setNotificationPushEnqueuer,
} from './services/notifications.ts'
import { appCredentialsFromSettings } from './services/oauth-app-settings.ts'
import {
  ensureDefaultOfficialFeed,
  officialRemoteHandles,
  readOfficialFeedSetting,
} from './services/official-feed.ts'
import { allowHttpIssuer, createDiscoveryCache, createOidcClient } from './services/oidc-client.ts'
import { createOidcDiscovery } from './services/oidc-discovery.ts'
import { createOidcProviderAdmin, oidcRedirectUri } from './services/oidc-providers.ts'
import { createOidcService } from './services/oidc.ts'
import { createPasswordChange, createPasswordRemoval } from './services/password-change.ts'
import { createPasswordOnlyAccounts } from './services/password-only-accounts.ts'
import { checkPasswordPrompt } from './services/password-prompt-check.ts'
import { defaultPeopleDeps, raiseDueImportantDates } from './services/people.ts'
import { createPgBoss } from './services/pg-boss.ts'
import { createPlanNotificationScheduler } from './services/plan-notifications.ts'
import { installProcessGuards } from './services/process-guards.ts'
import { createPublicTagModeration } from './services/public-tag-moderation.ts'
import { createPublicTagPruneQueue } from './services/public-tag-prune-queue.ts'
import {
  applyInstanceTagFollowsAtStartup,
  createLocalPublicTagPosts,
  createPublicTagActions,
  createPublicTagInboxHooks,
  createPublicTagIngest,
  readInstanceFollowedTags,
  readPublicTagPages,
  readPublicTagRetentionDays,
} from './services/public-tags.ts'
import { accountUploadLimiter, createTokenBucketLimiter, RATE_LIMITS } from './services/rate-limit.ts'
import { configureRecipeSiteConnections, recipeSiteConnections } from './services/recipes/connection.ts'
import {
  createRelayActions,
  createRelayInboxHooks,
  ensureDefaultRelays,
  relayRecipients,
  retryErroredRelays,
} from './services/relays.ts'
import { createReminderScheduler } from './services/reminder-scheduler.ts'
import { raiseDueReminders, reminderDeps } from './services/reminders.ts'
import { infoPagesIndexable } from './services/robots.ts'
import { safeFetchGet } from './services/safe-fetch.ts'
import { defaultScorecardReminderDeps, raiseScorecardRetests } from './services/scorecard/reminders.ts'
import { defaultScrobbleStoreDeps, type Scrobble, storeScrobbles } from './services/scrobbles.ts'
import { initSentry, Sentry } from './services/sentry.ts'
import { createConfirmationWays, createSessionConfirmations } from './services/session-confirmations.ts'
import { createSessionRevocation } from './services/session-revocation.ts'
import { createSessionsValidFrom } from './services/sessions-valid-from.ts'
import { getSettings } from './services/settings.ts'
import { notifyWithdrawnEmailVerifications } from './services/shared-verified-emails.ts'
import {
  closeHttpServer,
  createShutdownHandler,
  JOB_STOP_TIMEOUT_MS,
  startUnrefTimer,
} from './services/shutdown.ts'
import {
  createSignInSettingsAdmin,
  readPasswordSignIn,
  readSignInSettings,
} from './services/sign-in-settings.ts'
import { createSourceEnrichQueue, type SourceEnrichQueue } from './services/source-enrich-queue.ts'
import { garminActivityExternalId } from './services/source-identity.ts'
import { createStravaQueue, type StravaQueue } from './services/strava-queue.ts'
import {
  defaultStrengthPlanReminderDeps,
  raiseStrengthPlanReminders,
} from './services/strength-plan-reminders.ts'
import { defaultStrengthScoreMetricsDeps } from './services/strength-score-metrics/deps.ts'
import { createStrengthScoreQueue, type StrengthScoreQueue } from './services/strength-score-metrics/queue.ts'
import { refreshStrengthScoreMetrics } from './services/strength-score-metrics/refresh.ts'
import { createSyncAlertsScheduler } from './services/sync-alerts-scheduler.ts'
import { defaultSyncAlertDeps, raiseSyncAlerts } from './services/sync-alerts.ts'
import { createSyncProvider } from './services/sync-provider.ts'
import { resetProviderSyncState } from './services/sync-reset.ts'
import { createSyncScheduler } from './services/sync-scheduler.ts'
import { getVisibleSyncStates } from './services/sync-states.ts'
import { readTagActorHost } from './services/tag-actor-host.ts'
import {
  backfillReplyLinks,
  type RetroEnrichTrigger,
  retroEnrichTimelineEntries,
} from './services/timeline-retro-enrich.ts'
import { ownActorUri } from './services/timeline.ts'
import { analyseTrack, createTrackAnalyseStepDeps } from './services/track-analyse.ts'
import { defaultTrackBackfillJobDeps } from './services/track-backfill.ts'
import {
  createTrackAnalyseQueue,
  createTrackBackfillQueue,
  type TrackAnalyseQueue,
  type TrackBackfillQueue,
} from './services/track-queues.ts'
import { defaultUploadHandlers, runUpload } from './services/upload-urls.ts'
import {
  createUsageRecorder,
  installUsageRecorder,
  recordUsage,
  startUsageFlushing,
} from './services/usage-recorder.ts'
import { createWahooService } from './services/wahoo.ts'
import { createWayInNotifier } from './services/way-in-notices.ts'
import { createWaysIn } from './services/ways-in.ts'
import { createWebPushQueue } from './services/web-push-queue.ts'
import { createWebPush } from './services/web-push.ts'
import { createWebAuthnService } from './services/webauthn.ts'
import { withTimeout } from './services/with-timeout.ts'
import { defaultWorkoutEffortsDeps } from './services/workout-efforts/deps.ts'
import { refreshWorkoutEfforts } from './services/workout-efforts/refresh.ts'
import { baseUrlSetting } from './utils.ts'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: string
      /** The connected app whose scoped token the request carries. */
      app_client_id?: string
    }
  }
}

const rederiveHealthConnectHistory = async (user: string): Promise<void> => {
  try {
    const { created, duplicates, retyped, skipped } = await rederiveHealthConnectEventsOnce(user)
    if (skipped) return
    console.info(
      `🩸 Health Connect cycle, sexual activity and breathing history for ${user}: ${created} activit(ies), ` +
        `${retyped} breathing session(s) retyped, ${duplicates} duplicate(s) removed`,
    )
  } catch (error) {
    console.error(`⚠️ Health Connect cycle and breathing history failed for ${user}:`, error)
  }
}

const splitSleepAsAndroidSleeps = async (user: string): Promise<void> => {
  try {
    const { failed, overwritten, sessions, skipped } = await splitSleepAsAndroidSleepsOnce(user)
    if (skipped || sessions === 0) return
    console.info(
      `😴 Sleep as Android history for ${user}: ${sessions} session(s) under their own source, ` +
        `${overwritten} of them restored from a copy, ${failed} record(s) skipped`,
    )
  } catch (error) {
    console.error(`⚠️ Sleep as Android history failed for ${user}:`, error)
  }
}

// eslint-disable-next-line complexity -- server setup orchestration
const main = async () => {
  const unauthorized = httpError(401, 'Unauthorized')
  const forbidden = httpError(403, 'Forbidden')

  const sessionSecret = process.env.SESSION_SECRET ?? ''
  const invitationAuth = createInvitationAuth(sessionSecret, {
    cancelledAt: () => readInvitationsCancelledAt(getCentralDb()),
  })
  const exportTokens = createExportTokens(sessionSecret)

  const postListenCallbacks: Array<() => Promise<void>> = []

  await configureFederationLogging()
  await initializeCentralDb()
  console.info(`⏱️ Central DB ready ${process.uptime().toFixed(1)} s after process start`)
  const centralDb = getCentralDb()

  const deletedUsers = createDeletedUsers({ list: () => centralDb.listDeletedUsernames() })
  await deletedUsers.refresh()
  const stopDeletedUsersRefresh = deletedUsers.startRefreshing()
  const isDeletedUser = (user: string) => deletedUsers.has(user)
  const sessionsValidFrom = createSessionsValidFrom({ list: () => centralDb.listSessionsValidFrom() })
  await sessionsValidFrom.load()
  const stopSessionsValidFromRefresh = sessionsValidFrom.startRefreshing()
  const auth = createAuth(sessionSecret, { sessionsValidFrom: sessionsValidFrom.get })
  const apiTokenAuth = createApiTokenAuth({ centralDb, isDeletedUser, now: () => new Date() })
  const bearerAuth = createBearerUser({ apiTokens: apiTokenAuth, auth })

  const usageRecorder = createUsageRecorder({
    flush: (rows) => centralDb.upsertUsageRows(rows.filter((row) => !isDeletedUser(row.username))),
  })
  installUsageRecorder(usageRecorder)
  const stopUsageFlushing = startUsageFlushing(usageRecorder)

  // Initialize Sentry as early as possible after centralDb is available.
  // DSN is read from server_settings (configured via Admin Settings).
  await initSentry(centralDb)

  const webHost = baseUrlSetting(process.env.WEB_HOST, 'http://localhost:5173')
  const apiBaseUrl = baseUrlSetting(process.env.API_BASE_URL, 'http://localhost:3000')
  console.info(`🌐 WEB_HOST=${webHost} API_BASE_URL=${apiBaseUrl}`)
  const infoPagesRule = infoPagesIndexable(process.env.INDEX_INFO_PAGES, webHost)
  if (infoPagesRule.warning) console.warn(infoPagesRule.warning)
  console.info(
    `🔎 Information pages are ${infoPagesRule.indexable ? 'indexable' : 'kept out of search engines'} (INDEX_INFO_PAGES=${process.env.INDEX_INFO_PAGES ?? 'unset'})`,
  )
  configureStructuredChallenge({ apiBaseUrl, webHost })
  configureRecipeSiteConnections({ apiBaseUrl, sessionSecret, webHost })
  const dumpExporter = createDumpExporter()
  const dataExport = {
    exporter: dumpExporter,
    requestDumpLink: createDumpLinkIssuer({ apiBaseUrl, exporter: dumpExporter, tokens: exportTokens }),
    tokens: exportTokens,
  }

  // Path to the built SPA index.html, so /u/* share pages can serve
  // crawler-visible <head> meta. In the Docker image nginx serves this same
  // file. Unset in local dev (vite serves /u/* directly).
  const webIndexPath = process.env.WEB_INDEX_PATH

  // WebAuthn / passkey configuration. The Relying Party ID must match the
  // origin the user's browser sees (i.e. the web host) — not the API host,
  // which can be on a different subdomain.
  const deriveHost = (url: string, label: string): string => {
    try {
      return new URL(url).hostname
    } catch {
      console.warn(
        `⚠️ Could not parse ${label}=${url} for WebAuthn RP ID; falling back to "localhost". ` +
          `Set WEBAUTHN_RP_ID explicitly to silence this.`,
      )
      return 'localhost'
    }
  }
  const rpID = process.env.WEBAUTHN_RP_ID ?? deriveHost(webHost, 'WEB_HOST')
  const rpName = process.env.WEBAUTHN_RP_NAME ?? 'Aurboda'
  const androidPackageName = process.env.ANDROID_APP_PACKAGE ?? OFFICIAL_ANDROID_PACKAGE
  const { fingerprints: androidFingerprints, invalid: invalidAndroidFingerprints } =
    resolveAndroidFingerprints(androidPackageName, process.env.ANDROID_APP_FINGERPRINTS ?? '')
  if (invalidAndroidFingerprints.length > 0) {
    console.warn(
      `⚠️ Skipping malformed ANDROID_APP_FINGERPRINTS entries (want 32 colon-separated hex bytes): ` +
        invalidAndroidFingerprints.join(', '),
    )
  }
  const expectedOrigins = [
    ...(process.env.WEBAUTHN_ORIGINS ?? webHost)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    ...androidFingerprints.map(androidApkKeyHashOrigin),
  ]
  const webAuthn = createWebAuthnService({ expectedOrigins, rpID, rpName }, centralDb)
  console.info(`🔐 WebAuthn rpID=${rpID} origins=${expectedOrigins.join(',')}`)

  const wellKnown = {
    androidFingerprints,
    androidPackageName,
    apiBaseUrl,
    version: appVersion(),
  }

  const envOuraClientId = process.env.OURA_CLIENT
  const envOuraClientSecret = process.env.OURA_SECRET
  if (envOuraClientId || envOuraClientSecret) {
    const [existingId, existingSecret] = await Promise.all([
      centralDb.getServerSetting('oura_client_id'),
      centralDb.getServerSetting('oura_client_secret'),
    ])
    if (!existingId && envOuraClientId) {
      await centralDb.setServerSetting('oura_client_id', envOuraClientId)
      console.info('Migrated OURA_CLIENT env → server_settings.oura_client_id')
    }
    if (!existingSecret && envOuraClientSecret) {
      await centralDb.setServerSetting('oura_client_secret', envOuraClientSecret)
      console.info('Migrated OURA_SECRET env → server_settings.oura_client_secret')
    }
    console.info('DEPRECATION: OURA_CLIENT/OURA_SECRET envs are deprecated. Use Admin Settings.')
  }

  const getOuraCredentials: OuraCredentialGetter = async (change = {}) => {
    const [clientId, clientSecret] = await Promise.all(
      (['oura_client_id', 'oura_client_secret'] as const).map(async (key) =>
        change[key] === undefined ? centralDb.getServerSetting(key) : change[key],
      ),
    )
    if (!clientId || !clientSecret) {
      throw new Error('Oura not configured — set credentials in Admin Settings')
    }
    return { clientId, clientSecret }
  }

  const oura = ouraClient(getOuraCredentials, apiBaseUrl, {
    onUserAuthenticated: (ouraUserId, username) => centralDb.upsertOuraUserMapping(ouraUserId, username),
  })

  // No server-side credentials: per-user session tokens and Personal API keys.
  const garminPersonal = garminPersonalClient()
  const garmin = garminRoutedClient({ personal: garminPersonal, session: garminClient() })

  // Credentials are read from the DB on each request, not captured at startup.
  const getStravaCredentials = async () => {
    const clientId = await centralDb.getServerSetting('strava_client_id')
    const clientSecret = await centralDb.getServerSetting('strava_client_secret')
    if (!clientId || !clientSecret) {
      throw new Error('Strava not configured — set credentials in Admin Settings')
    }
    return { clientId, clientSecret }
  }

  const strava = stravaClient(getStravaCredentials, apiBaseUrl, {
    onUserAuthenticated: (stravaAthleteId, username) =>
      centralDb.upsertStravaAthleteMapping(stravaAthleteId, username),
  })

  // Gravl: OAuth app is optional (admin setting); users can also paste a
  // personal token, so the client is always created and resolves per user.
  const getGravlCredentials = async () => {
    const clientId = await centralDb.getServerSetting('gravl_client_id')
    const clientSecret = await centralDb.getServerSetting('gravl_client_secret')
    return clientId && clientSecret ? { clientId, clientSecret } : null
  }
  const gravl = gravlClient(getGravlCredentials, apiBaseUrl)

  const dropbox = dropboxClient(appCredentialsFromSettings(centralDb, 'dropbox'), apiBaseUrl)
  const withings = withingsClient(appCredentialsFromSettings(centralDb, 'withings'), apiBaseUrl)
  const wahoo = wahooClient(appCredentialsFromSettings(centralDb, 'wahoo'), apiBaseUrl, {
    onUserAuthenticated: (wahooUserId, username) => centralDb.upsertWahooUserMapping(wahooUserId, username),
  })

  const getGarminOAuthCredentials = async () => {
    const clientId = await centralDb.getServerSetting('garmin_client_id')
    const clientSecret = await centralDb.getServerSetting('garmin_client_secret')
    return clientId && clientSecret ? { clientId, clientSecret } : null
  }
  const garminOAuth = garminOAuthClient(getGarminOAuthCredentials, apiBaseUrl, {
    deleteGarminUserMappingByUsername: (username) => centralDb.deleteGarminUserMappingByUsername(username),
    getGarminUserIdByUsername: (username) => centralDb.getGarminUserIdByUsername(username),
    upsertGarminUserMapping: (garminUserId, username) =>
      centralDb.upsertGarminUserMapping(garminUserId, username),
  })
  const garminHistory = garminBackfill({
    auditInfo,
    auditWarn,
    getAccessToken: (user) => garminOAuth.getAccessToken(user),
    getAllSyncStates: (user, provider) => getAllSyncStates(user, provider),
    getEarliestRawRecordTime: (user, source) => getEarliestRawRecordTime(user, source),
    getOAuthToken: (user, provider) => getOAuthToken(user, provider),
    http: axios.create({ headers: { Accept: 'application/json' } }),
    now: () => new Date(),
    raiseBestEffort: notifier.raiseBestEffort,
    setSyncHistory: (user, provider, dataType, history) => setSyncHistory(user, provider, dataType, history),
    upsertSyncState: (user, state) => upsertSyncState(user, state),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  })

  // Deduction queue is assigned once pg-boss is up (below). The notifier closes
  // over the variable, so it starts enqueuing as soon as the queue exists.
  let deductionQueue: DeductionQueue | null = null
  let autoshareQueue: AutoshareQueue | null = null
  let strengthScoreQueue: StrengthScoreQueue | null = null
  const activityNotifier: ActivityNotifier = (user, activityType, start, end, sourceRuleId) => {
    void deductionQueue?.enqueueEvaluation({
      activity_type: activityType,
      source_rule_id: sourceRuleId,
      user,
      window_end: end.toISOString(),
      window_start: start.toISOString(),
    })
    // Auto-share rules (#903) evaluate the same mutation windows, after a
    // stabilisation delay (the queue's startAfter). Fire-and-forget.
    void autoshareQueue?.enqueueEvaluation(user, start, end)
    void strengthScoreQueue?.enqueueRefresh(user)
  }
  const checkInServiceDeps: CheckInDeps = { ...checkInDeps, activityMutated: activityNotifier }
  // Home Assistant location pull. The detection trigger is built much
  // further down (it needs the geocode queue, which needs pg-boss), so the
  // post-sync hook reads it through this holder once it exists.
  let triggerDetectionForUser: ((user: string) => void) | null = null
  const homeAssistant = homeAssistantClient(
    homeAssistantReachability(process.env.HOME_ASSISTANT_ALLOW_PRIVATE_ADDRESSES === 'true'),
  )
  const homeAssistantSyncDeps = defaultHomeAssistantSyncDeps(homeAssistant, (user, start, end) => {
    triggerDetectionForUser?.(user)
    activityNotifier(user, '*', start, end)
  })
  const syncHomeAssistant = (user: string, options?: { fullResync?: boolean; startDate?: Date }) =>
    syncHomeAssistantLocations(user, homeAssistantSyncDeps, options)

  const NAMED_LOCATION_LOOKBACK_MS = 90 * 86_400_000
  const onNamedLocationsChanged: NamedLocationsChanged = (user) =>
    activityNotifier(user, '*', new Date(Date.now() - NAMED_LOCATION_LOOKBACK_MS), new Date())

  let trackAnalyseQueue: TrackAnalyseQueue | null = null
  let trackBackfillQueue: TrackBackfillQueue | null = null
  const onTrackWritten = (user: string, activityId: string): void => {
    trackAnalyseQueue?.enqueue(user, activityId)
  }

  // A Garmin detail sync that lands after an activity was shared re-federates
  // its posts as an Update. The feed fan-out is built further down, hence the let.
  let feedUpdated: FeedDeliver['updated'] | null = null
  const onActivityDetailSynced = (user: string, activityId: string): void => {
    if (!feedUpdated) return
    refreshFeedPostsForActivity(user, activityId, createFeedRefreshDeps(feedUpdated)).catch((err: unknown) =>
      console.warn(`⚠️ feed refresh after detail sync failed for ${user}/${activityId}:`, err),
    )
  }

  const serverSideImports = serverSideActivityFileImports(
    defaultArchiveImportDeps({ onActivityMutated: activityNotifier, onTrackWritten }),
  )
  const dropboxService = createDropboxService({
    client: dropbox,
    getFolder: (user) => getDropboxFolder(user),
    getVisibleSyncStates: (user, provider) => getVisibleSyncStates(user, provider),
    resetSyncState: (user) => resetProviderSyncState(user, 'dropbox'),
    setAccountEmail: (user, email) => setDropboxAccountEmail(user, email),
    runPass: (user) =>
      syncDropboxFolder(user, {
        auditInfo,
        auditWarn,
        client: dropbox,
        getFolder: (u) => getDropboxFolder(u),
        imports: serverSideImports,
        now: () => new Date(),
        setCursor: (u, folderPath, cursor) => setDropboxCursor(u, folderPath, cursor),
        upsertSyncState: (u, state) => upsertSyncState(u, state),
      }),
    setFolderPath: (user, folderPath) => setDropboxFolderPath(user, folderPath),
  })

  const nextcloudClient = createNextcloudClient({ allowPrivate: () => calendarAllowsPrivateAddresses() })
  const nextcloudContacts = createNextcloudContactsService({
    auditWarn,
    clear: (user) => deleteContactAddressbooks(user, NEXTCLOUD_PROVIDER),
    client: nextcloudClient,
    getConnection: (user) => getNextcloudConnection(user),
    link: (user, input) => linkContact(user, input),
    listAddressbooks: (user) => listContactAddressbooks(user, NEXTCLOUD_PROVIDER),
    listLinks: (user) => listContactLinks(user, NEXTCLOUD_PROVIDER),
    listPeople: (user) => listPeople(user),
    now: () => new Date(),
    setAddressbookError: (user, id, error) => setContactAddressbookError(user, id, error),
    setAddressbookSynced: (user, id, read) => setContactAddressbookSynced(user, id, read),
    setLinkMissing: (user, personId) => setContactLinkMissing(user, personId),
    syncPerson: (user, personId, contact, now) => syncLinkedPerson(user, personId, contact, now),
    unlink: (user, personId) => deleteContactLink(user, personId),
    upsertSyncState: (user, state) => upsertSyncState(user, state),
  })
  const nextcloudFiles = createNextcloudFilesService({
    auditInfo,
    auditWarn,
    client: nextcloudClient,
    deleteSeen: (user, paths) => deleteNextcloudFilesSeen(user, paths),
    deleteSeenBelow: (user, folderPath) => deleteNextcloudFilesSeenBelow(user, folderPath),
    getConnection: (user) => getNextcloudConnection(user),
    getFolder: (user) => getNextcloudFilesFolder(user),
    imports: serverSideImports,
    listSeen: (user) => listNextcloudFilesSeen(user),
    markSeen: (user, seen) => markNextcloudFileSeen(user, seen),
    now: () => new Date(),
    setFolder: (user, path) => setNextcloudFilesFolder(user, path),
    upsertSyncState: (user, state) => upsertSyncState(user, state),
  })
  const nextcloudService = createNextcloudService({
    clearAuthFailures: (user) => clearSyncAuthFailures(user, [NEXTCLOUD_PROVIDER]),
    client: nextcloudClient,
    contacts: nextcloudContacts,
    deleteConnection: (user) => deleteNextcloudConnection(user),
    deleteLogin: (user) => deleteNextcloudLogin(user),
    files: nextcloudFiles,
    getCalendars: (user) => getNextcloudCalendars(user),
    getConnection: (user) => getNextcloudConnection(user),
    getIcsCalendarNames: async (user) => ((await getSettings(user)).calendars ?? []).map(({ name }) => name),
    getLogin: (user) => getNextcloudLogin(user),
    getVisibleSyncStates: (user, provider) => getVisibleSyncStates(user, provider),
    now: () => new Date(),
    resetSyncState: (user) => resetProviderSyncState(user, NEXTCLOUD_PROVIDER),
    runPass: (user) =>
      runParts([
        () =>
          syncNextcloudCalendars(user, {
            auditWarn,
            fetchIcs: (url, credentials) =>
              createFetchIcs({ allowPrivate: calendarAllowsPrivateAddresses() })(url, credentials),
            getCalendars: (u) => getNextcloudCalendars(u),
            getConnection: (u) => getNextcloudConnection(u),
            listCalendars: (connection) => nextcloudClient.listCalendars(connection),
            now: () => new Date(),
            setCalendarError: (u, href, error) => setNextcloudCalendarError(u, href, error),
            setCalendarSynced: (u, href, read) => setNextcloudCalendarSynced(u, href, read),
            storeFeed: (u, name, ics, options) => storeCalendarFeed(u, name, ics, options),
            upsertSyncState: (u, state) => upsertSyncState(u, state),
          }),
        () => nextcloudContacts.syncContacts(user),
        () => nextcloudFiles.syncFiles(user),
      ]),
    setCalendars: (user, calendars) => setNextcloudCalendars(user, calendars),
    setConnection: (user, connection) => setNextcloudConnection(user, connection),
    setLogin: (user, login) => setNextcloudLogin(user, login),
  })

  const wahooAppHold = createWahooAppHold()
  const wahooImportDeps = {
    auditWarn,
    client: wahoo,
    getWorkouts: (u: string, ids: number[]) => getWahooWorkouts(u, ids),
    imports: serverSideImports,
    setWorkoutOutcome: (u: string, id: number, outcome: WahooWorkoutOutcome) =>
      setWahooWorkoutOutcome(u, id, outcome),
  }
  const wahooService = createWahooService({
    client: wahoo,
    deleteHistory: (user) => deleteWahooHistory(user),
    deleteUserMapping: (user) => centralDb.deleteWahooUserMappingByUsername(user),
    getVisibleSyncStates: (user, provider) => getVisibleSyncStates(user, provider),
    resetSyncState: (user) => resetProviderSyncState(user, 'wahoo'),
    runPass: (user) =>
      syncWahooWorkouts(user, {
        ...wahooImportDeps,
        appHold: wahooAppHold,
        auditInfo,
        getHistory: (u) => getWahooHistory(u),
        getMappedWahooUserId: (u) => centralDb.getWahooUserIdByUsername(u),
        getSyncState: (u) => getProviderSyncState(u, WAHOO_PROVIDER, WAHOO_DATA_TYPE),
        getUsernameByWahooUserId: (wahooUserId) => centralDb.getUsernameByWahooUserId(wahooUserId),
        now: () => new Date(),
        saveWahooUserMapping: (wahooUserId, u) => centralDb.upsertWahooUserMapping(wahooUserId, u),
        setHistory: (u, history) => setWahooHistory(u, history),
        upsertSyncState: (u, state) => upsertSyncState(u, state),
      }),
  })

  const accountGate = createAccountGate({ centralDb })
  const isReadOnly = (user: string) => safeIsReadOnly(accountGate, user)

  // Create sync provider for auto-syncing data before queries. onActivitySynced
  // lets background scrobble syncs trigger deduction rules (e.g. auto-tagging),
  // like the REST /sync routes — here fired only when a sync ingests new data.
  // A read-only account (plan expired past the grace period) is never pulled.
  const ungatedSyncProvider = createSyncProvider({
    dropbox: dropboxService,
    wahoo: wahooService,
    nextcloud: nextcloudService,
    garmin,
    getLastFmApiKey: () => centralDb.getLastFmApiKey(),
    gravl,
    oura,
    withings,
    onActivityDetailSynced,
    onActivitySynced: activityNotifier,
    onTrackWritten,
    syncHomeAssistant: (user) => syncHomeAssistant(user),
    syncWeather: (user) => syncWeather(user, defaultWeatherSyncDeps()),
  })
  const syncProvider = gateSyncProvider(ungatedSyncProvider, isReadOnly)

  // Initialize shared pg-boss instance and job queues (before MCP mount)
  const boss = await createPgBoss()

  const engineDeps = createDefaultEngineDeps(activityNotifier)

  if (boss) {
    try {
      deductionQueue = await createDeductionQueue(boss, {
        buildFullWindow: (user) => buildFullWindow(user, engineDeps),
        deleteRuleActivities: (user, ruleId) => removeRuleActivities(user, ruleId),
        engineDeps,
        evaluateAllRules,
        expandAncestorTypes,
        getDeductionRules: getDeductionRulesByIds,
        getEnabledRules: getEnabledDeductionRules,
      })
    } catch (error) {
      console.error('Failed to initialize deduction queue:', error)
    }
  }
  if (!deductionQueue) {
    console.warn('⚠️ Deduction auto-evaluation disabled - rules will only run on manual trigger')
  }

  // Initialize calorie computation queue (uses shared boss).
  // Without this, HR ingestion falls back to fire-and-forget which still
  // returns the response fast but loses the cross-instance batching.
  let calorieQueue: CalorieQueue | null = null
  if (boss) {
    try {
      calorieQueue = await createCalorieQueue(boss, { triggerCalorieComputation })
    } catch (error) {
      console.error('Failed to initialize calorie queue:', error)
    }
  }
  if (!calorieQueue) {
    console.warn('⚠️ Calorie queue disabled - HR ingestion will fire-and-forget computation')
  }

  let stravaQueue: StravaQueue | null = null
  if (boss) {
    try {
      stravaQueue = await createStravaQueue(boss, {
        getAccessToken: (user) => strava.getAccessToken(user),
        getActivity: (token, id) => strava.getActivity(token, id),
        getActivityStreams: (token, id) => strava.getActivityStreams(token, id),
        isReadOnly,
        listActivities: (token, params) => strava.listActivities(token, params),
        processDeps: {
          auditInfo,
          insertActivity,
          insertLocations,
          insertRawRecord,
          insertTimeSeries,
          onActivityProcessed: (user, result) =>
            activityNotifier(user, '*', result.start_time, result.end_time),
          onTrackWritten,
          resolveOrCreateActivityType,
          softDeleteSupersededLocations,
          upsertActivityTrack,
        },
        updateSyncState: async (user, dataType, updates) => {
          await upsertSyncState(user, {
            data_type: dataType,
            provider: 'strava',
            status: (updates.status as 'idle' | 'syncing' | 'error' | 'rate_limited') ?? 'idle',
            error_message: updates.error_message as string | undefined,
            last_sync_time: updates.last_sync_time as Date | undefined,
          })
        },
      })
    } catch (error) {
      console.error('Failed to initialize Strava queue:', error)
    }
  }

  const httpd = express()

  const userDb = new Client({ database: 'postgres' })
  await userDb.connect()

  const adminUsers = createAdminUsers({
    billingSettings: () => readBillingSettings(centralDb),
    centralDb,
    databaseSizes: () => getUserDatabaseSizes(userDb),
    listUsers: () => listUserNames(userDb),
    tableSizes: async (username) => getLargestTables(await getDbForUser(username)),
  })

  // Land this deploy's schema changes in the background, so no user's first
  // authenticated request pays for the sweep (#1125). Gated per user by the
  // schema fingerprint, so a deploy that changed no DDL only reads one marker
  // row per user.
  postListenCallbacks.push(async () => {
    const { migrated, skipped, failed } = await migrateAllUsers(userDb)
    console.info(
      `🗃️ Schema sweep done: ${migrated} migrated, ${skipped} already current, ${failed} failed ` +
        `(${process.uptime().toFixed(1)} s after process start)`,
    )
    const users = await listUserNames(userDb)
    if (trackBackfillQueue) {
      for (const user of users) await trackBackfillQueue.enqueue(user, 120)
    }
    for (const user of users) {
      try {
        await reconcileExportedSharedFoodItems(user)
        await backfillMealFoodItemNames(user)
      } catch (error) {
        console.error(`⚠️ Food item reference upkeep failed for ${user}:`, error)
      }
    }
    for (const user of users) {
      try {
        const { days, skipped: alreadyDone } = await rematerializeSupersededOnce(user)
        if (!alreadyDone) console.info(`🔁 Re-materialized supersession for ${user} over ${days} day(s)`)
        const dayRows = await rematerializeDayRowsOnce(user)
        if (!dayRows.skipped) {
          console.info(`🔁 Re-materialized whole-day rows for ${user} over ${dayRows.days} day(s)`)
        }
      } catch (error) {
        console.error(`⚠️ Supersession re-materialization failed for ${user}:`, error)
      }
    }
    for (const user of users) {
      await rederiveHealthConnectHistory(user)
      await splitSleepAsAndroidSleeps(user)
    }
    for (const user of users) {
      try {
        const { converted, deleted, kept } = await retireSingleLiftTypes(user)
        if (converted > 0 || deleted.length > 0 || kept.length > 0) {
          console.info(
            `🏋️ Retired single-lift types for ${user}: ${converted} activit(ies) converted, ` +
              `deleted [${deleted.join(', ')}], kept as custom [${kept.join(', ')}]`,
          )
        }
      } catch (error) {
        console.error(`⚠️ Single-lift type retirement failed for ${user}:`, error)
      }
    }
  })

  postListenCallbacks.push(() =>
    checkPasswordPrompt({
      asksForPassword,
      listUsers: () => listUserNames(userDb),
      serviceRole: process.env.PGUSER,
    }),
  )

  // Accounts from before signup dates were tracked get a row without one.
  postListenCallbacks.push(async () => {
    try {
      const added = await backfillAccounts(centralDb, await listUserNames(userDb))
      if (added > 0) console.info(`👤 Recorded ${added} pre-existing user account(s)`)
    } catch (error) {
      console.error('⚠️ User account backfill failed:', error)
    }
  })

  postListenCallbacks.push(async () => {
    try {
      await notifyWithdrawnEmailVerifications({ centralDb, raise: notifier.raise })
    } catch (error) {
      console.error('⚠️ Telling accounts of withdrawn email verifications failed:', error)
    }
  })

  const androidApp = await readAndroidApp()
  const changelog = readChangelogFile()
  postListenCallbacks.push(async () => {
    const outcome = await announceChangelog({
      getAnnounced: () => centralDb.getServerSetting('changelog_announced'),
      listUsers: () => listUserNames(userDb),
      raiseBestEffort: notifier.raiseBestEffort,
      releases: changelog,
      setAnnounced: (id) => centralDb.setServerSetting('changelog_announced', id),
    })
    if (outcome === 'announced') console.info(`📣 Announced release ${changelog[0]?.id} to every user`)
  })

  httpd.use(noSniff)
  // CORS must come before the routers for preflight requests
  httpd.use(cors({ exposedHeaders: ['Retry-After'], origin: true }))
  httpd.use(robotsNoindex)

  const clientIp = createClientIp((message) => console.warn(message))
  const rateLimits = createRateLimits({
    accountOf: bearerAccount(bearerAuth),
    clientIp,
    now: Date.now,
    uploadLimiter: accountUploadLimiter,
  })
  mountRateLimits(httpd, rateLimits)

  const mailer = createMailer({ centralDb })
  const passwordSignIn = () => readPasswordSignIn(centralDb)
  const countPasskeys = async (user: string) => (await getWebAuthnCredentialsForUser(user)).length
  const passwordOnly = createPasswordOnlyAccounts({
    countPasskeys,
    listUsers: () => listUserNames(userDb),
    store: centralDb,
  })
  postListenCallbacks.push(async () => {
    try {
      await passwordOnly.refreshPasskeyCounts()
    } catch (error) {
      console.error('⚠️ Counting passkeys at startup failed:', error)
    }
  })
  const confirmations = createSessionConfirmations({ auth, store: centralDb })
  const confirmationWait = createConfirmationWait({
    audit: (user, message, details) => auditWarn(user, 'auth', message, details),
    limiter: createTokenBucketLimiter(RATE_LIMITS.confirmation_waits, Date.now),
    raise: notifier.raise,
    sendAccountEmail: mailer.sendAccountEmail,
    store: centralDb,
  })
  const confirmationWays = createConfirmationWays({
    countPasskeys,
    emailConfigured: mailer.isConfigured,
    isValidUsername,
    passwordSignIn,
    store: centralDb,
  })
  const waysIn = createWaysIn({ auth })
  const wayInChanged = createWayInNotifier({
    audit: (user, message, details) => auditInfo(user, 'auth', message, details),
    mailer,
  })
  const accountRecovery = createAccountRecovery({
    audit: (user, message) => auditInfo(user, 'auth', message),
    centralDb,
    clearFailedLogins: rateLimits.failedLogins.clear,
    createSessionToken: (user, issuedAt) => confirmations.signIn(user, { issuedAt }),
    isValidUsername,
    mailer,
    pruneAuditLog: async (user) => pruneAuditLog(user, await centralDb.getAuditLogRetentionDays()),
    recoveryLimiter: createTokenBucketLimiter(RATE_LIMITS.recovery_mails, Date.now),
    passwordSignIn,
    sessionsEnded: sessionsValidFrom.set,
    setPassword: async (user, password, accounts) => {
      await setUserPassword(userDb, user, password)
      await accounts.setPasswordLogin(user, true)
    },
    verificationLimiter: createTokenBucketLimiter(RATE_LIMITS.verification_mails, Date.now),
    waysIn,
    webHost,
  })
  const accountEmail: AccountEmailDeps = {
    audit: (user, message) => auditInfo(user, 'auth', message),
    centralDb,
    emailEnabled: mailer.isConfigured,
    sendChangeNotice: (previousEmail, username, notice) =>
      mailer.send(previousEmail, emailChangedNoticeEmail({ ...notice, username }), 'recovery_notice'),
    sendVerification: accountRecovery.sendVerification,
  }
  const startEmailVerification = (user: string) => startVerification(accountEmail, user)
  const passwordDeps = {
    audit: (user: string, message: string) => auditInfo(user, 'auth', message),
    auth,
    checkPassword: async (user: string, password: string) => {
      try {
        await loginToUserDb(user, password)
        return true
      } catch (error) {
        if (isInvalidPasswordError(error)) return false
        throw error
      }
    },
    createSessionToken: (user: string, issuedAt: Date) => confirmations.signIn(user, { issuedAt }),
    getPasswordLogin: centralDb.getPasswordLogin,
    hasAccountRow: async (user: string) => (await centralDb.getUserAccount(user)) !== null,
    mailer,
    sessionsEnded: sessionsValidFrom.set,
    setPassword: (user: string, password: string) => setUserPassword(userDb, user, password),
    setSessionsValidFrom: centralDb.setSessionsValidFrom,
  }
  const accountPassword = {
    beginAttempt: rateLimits.failedLogins.begin,
    change: createPasswordChange({ ...passwordDeps, passwordSignIn }),
    remove: createPasswordRemoval({
      ...passwordDeps,
      carryOver: confirmations.carryOver,
      createToken: auth.createToken,
      hasOtherWayIn: passwordOnly.hasOtherWayIn,
      passwordSignIn,
      setPasswordLogin: centralDb.setPasswordLogin,
    }),
    waysIn,
  }
  const sessionRevocation = createSessionRevocation({
    audit: (user, message, details) => auditInfo(user, 'auth', message, details),
    carryOver: confirmations.carryOver,
    createToken: auth.createToken,
    hasAccountRow: passwordDeps.hasAccountRow,
    sessionsEnded: passwordDeps.sessionsEnded,
    setSessionsValidFrom: passwordDeps.setSessionsValidFrom,
    userExists: (user) => userExists(userDb, user),
  })
  const adminAudit = createAdminAudit({ getAdmins: () => centralDb.getAdmins(), write: auditLog })

  const loginMethods = createLoginMethodCounter({
    countEnabledOidcLinks: centralDb.countEnabledOidcLinks,
    countPasskeys,
    getPasswordLogin: centralDb.getPasswordLogin,
  })
  const oidcRedirect = oidcRedirectUri(apiBaseUrl)
  const guardedFetch = createGuardedFetch({ allowInsecure: false })
  const oidcClient = createOidcClient({
    allowHttp: allowHttpIssuer(),
    guardedFetch,
    redirectUri: oidcRedirect,
    webHost,
  })
  const dynamicRegistrationEnabled = async () => (await readSignInSettings(centralDb)).dynamic_registration
  const oidcDiscovery = createOidcDiscovery({
    enabled: dynamicRegistrationEnabled,
    fetch: guardedFetch,
    limiters: {
      perClient: createTokenBucketLimiter(RATE_LIMITS.oidc_discoveries, Date.now),
      perDomain: createTokenBucketLimiter(RATE_LIMITS.oidc_discoveries_per_domain, Date.now),
    },
    register: oidcClient.register,
    store: centralDb,
  })
  const { signupBudget } = rateLimits
  const signupDeps = accountSignupDeps({
    centralDb,
    confirmations,
    invitationAuth,
    signupBudget,
    startEmailVerification,
    userDb,
  })
  const oidc = {
    clientIp,
    discovery: oidcDiscovery,
    loginNext: createLoginNext({
      anyPasswordOnly: passwordOnly.anyPasswordOnly,
      discovery: oidcDiscovery,
      passwordSignIn,
      store: centralDb,
    }),
    providers: createOidcProviderAdmin({
      allowHttp: allowHttpIssuer(),
      loginMethods,
      redirectUri: oidcRedirect,
      store: centralDb,
      verifyIssuer: async (issuer, clientId, clientSecret) => {
        await oidcClient.discover(issuer, clientId, clientSecret)
      },
    }),
    service: createOidcService({
      audit: (user, message, details) => auditError(user, 'auth', message, details),
      auditAdmins: (level, message, details, exclude) =>
        adminAudit(level, 'auth', message, details, { exclude }),
      createAccount: (input) => createAccount(signupDeps, input),
      createSessionToken: (user, issuedAt) => confirmations.signIn(user, { issuedAt }),
      discardAccount: async (user) => {
        await dropUserDb(userDb, user)
        signupBudget.giveBack()
        await centralDb.deleteAllCentralUserData(user)
      },
      discover: createDiscoveryCache(oidcClient),
      dynamicEnabled: dynamicRegistrationEnabled,
      ensureRegistered: oidcDiscovery.ensureRegistered,
      invitationAuth,
      loginMethods,
      notifyAdminsOfSignup: signupDeps.notifyAdmins,
      notifyAdminsOfUnfinishedSignup: (user) =>
        void notifyAdminsOfUnfinishedSignup({
          getAdmins: centralDb.getAdmins,
          raiseBestEffort: notifier.raiseBestEffort,
        })(user),
      redirectUri: oidcRedirect,
      startEmailVerification,
      store: centralDb,
      usernameTaken: (user) => isUsernameTaken(signupDeps, user),
      vouchesFor: oidcDiscovery.vouchesFor,
      wayInChanged,
      webHost,
    }),
    signInSettings: createSignInSettingsAdmin({
      audit: (admin, message, details) => auditInfo(admin, 'settings', message, details),
      centralDb,
      passwordOnly,
    }),
  }

  // Mount OAuth endpoints BEFORE body-parser (uses its own parsers)
  httpd.use(createOAuthRouter({ centralDb, webHost }))
  httpd.use(createOAuthAppsRouter({ centralDb }))

  const liveHub = createLiveHub({ emit: emitLiveNotify, openChannel: openLiveChannel })
  const onNewTimelineEntry = (user: string) => {
    void liveHub
      .notify(user, 'timeline')
      .catch((err) => console.error(`⚠️ timeline notify failed for ${user}:`, err))
  }

  const federationQueueAbort = new AbortController()
  const queuedDelivery = await federationDelivery(boss, centralDb)
  const tagActorHost = () => readTagActorHost(centralDb)
  const federationAllowPrivate = federationAllowsPrivateAddresses()
  // ActivityPub federation object (one instance, shared by the actor mount, the
  // MCP feed tools, and the REST feed router). `feedDeliver` fans a shared post
  // out to followers, fire-and-forget, so it's identical whether a post is
  // created via MCP or REST.
  // On a follow being accepted, backfill the followee's recent public posts into
  // the follower's timeline (fire-and-forget, time-boxed). `backfill` is defined
  // just below and only invoked later (on an inbound Accept), so the forward
  // reference is safe.
  const feedFederation = createFeedFederation(
    webHost,
    apiBaseUrl,
    onNewTimelineEntry,
    (user, actorUri) => backfill(user, actorUri),
    wellKnown.version,
    async () => (await centralDb.getSignupMode()) === 'open',
    isDeletedUser,
    isReadOnly,
    {
      instanceKeys: () => centralDb.getOrCreateInstanceActorKeyPair(),
      publicTagPosts: createPublicTagIngest(centralDb),
      relays: createRelayInboxHooks(centralDb),
      tagFollows: createPublicTagInboxHooks(centralDb),
    },
    queuedDelivery ?? undefined,
    tagActorHost,
    { allowPrivateAddress: federationAllowPrivate },
  )
  postListenCallbacks.push(() =>
    warnOfRefusedOwnOrigin({ allowPrivateAddress: federationAllowPrivate, origin: webHost }),
  )
  // Resolves once every delivery in flight has ended; boss.stop must wait for it, since these
  // workers are not pg-boss's own and a closed pool would leave their jobs active.
  const federationQueueStopped =
    queuedDelivery == null
      ? Promise.resolve()
      : feedFederation
          .startQueue(undefined, { signal: federationQueueAbort.signal })
          .catch((error: unknown) => console.error('⚠️ Federation delivery queue stopped:', error))
  const backfill = createTimelineBackfiller(feedFederation, webHost)
  const feedDeps = {
    apiBaseUrl,
    federation: feedFederation,
    hasLocalAccount: async (username: string) =>
      !isDeletedUser(username) && (await userExists(userDb, username)),
    listLocalBoostCardHolders: createLocalBoostCardHolders({ listUsers: () => listUserNames(userDb) }),
    listRelayRecipients: () => relayRecipients(centralDb),
    origin: webHost,
    publicTagPosts: createLocalPublicTagPosts({
      localActor: (ctx, user) => buildActorPerson(ctx, user, webHost),
      publicTagPages: () => readPublicTagPages(centralDb),
      store: centralDb,
    }),
    tagActorHost,
  }
  const threadFederation: ThreadFederation = {
    fetchThread: createSignedThreadFetch(feedFederation, webHost),
    push: createThreadPush(feedDeps),
    signal: createThreadSignal(feedDeps),
  }
  const relayActions = createRelayActions({ federation: feedFederation, origin: webHost, store: centralDb })
  const publicTagModeration = createPublicTagModeration({
    ownHost: new URL(webHost).hostname,
    store: centralDb,
  })
  const publicTagActions = createPublicTagActions({
    federation: feedFederation,
    origin: webHost,
    store: centralDb,
    tagActorHost,
  })
  try {
    if (
      await ensureDefaultOfficialFeed({
        centralDb,
        countUsers: async () => (await listUserNames(userDb)).length,
      })
    ) {
      console.info('📰 New installation: the official feed lists the Aurboda blog by default')
    }
  } catch (error) {
    console.error('⚠️ Default official feed not set:', error)
  }
  postListenCallbacks.push(() =>
    applyInstanceTagFollowsAtStartup({
      apply: (tags) => publicTagActions.apply(tags),
      readTags: () => readInstanceFollowedTags(centralDb),
    }),
  )
  postListenCallbacks.push(async () => {
    await retryErroredRelays({ federation: feedFederation, origin: webHost, store: centralDb })
    if ((await ensureDefaultRelays({ add: relayActions.add, centralDb, origin: webHost })) === 'seeded') {
      console.info('🛰️ Subscribed to the tags.pub relay by default')
    }
  })

  const accountDeleter = createAccountDeleter({
    announceDeletion: (user) => deliverActorDelete(feedDeps, user),
    centralDb,
    dropUserDb: (user) => dropUserDb(userDb, user),
    leaveChallenges: (user) => leaveAllChallenges(user, { apiBaseUrl, webHost }),
    integrations: [
      { disconnect: (user) => oura.disconnect(user), name: 'Oura' },
      { disconnect: (user) => strava.deauthorize(user), name: 'Strava' },
      { disconnect: (user) => gravl.disconnect(user), name: 'Gravl' },
      { disconnect: (user) => dropbox.disconnect(user), name: 'Dropbox' },
      { disconnect: (user) => withings.disconnect(user), name: 'Withings' },
      { disconnect: (user) => wahoo.disconnect(user), name: 'Wahoo' },
      { disconnect: (user) => garminOAuth.disconnect(user), name: 'Garmin' },
      {
        disconnect: async (user) => {
          await nextcloudService.disconnect(user)
        },
        name: 'Nextcloud',
      },
      { disconnect: (user) => recipeSiteConnections.disconnectAll(user), name: 'Byggvir' },
    ],
    listUsers: () => listUserNames(userDb),
    notifyAdmins: notifyAdminsOfAccountDeletion({
      getAdmins: centralDb.getAdmins,
      raiseBestEffort: notifier.raiseBestEffort,
    }),
    onDeleted: (user) => deletedUsers.add(user),
  })

  const accountPlans = createAccountPlans({
    centralDb,
    invalidate: (username) => accountGate.invalidate(username),
    userExists: (username) => userExists(userDb, username),
  })

  // Lazy retro-enrichment (#996): entries ingested before structured enrichment
  // shipped (or whose ingest-time enrichment failed transiently) get one more
  // attempt when the timeline is read. The `attempt` variant throws on transient
  // failures so those entries stay unstamped and retry later. One pass per user
  // at a time: a batch can outlive the web's 30s poll interval, and overlapping
  // passes would re-fetch the same candidates (#1014).
  const retroEnricher = createAurbodaEnrichAttempt(webHost)
  const retroInFlight = new Set<string>()
  const retroEnrichTimeline: RetroEnrichTrigger = (user) => {
    if (retroInFlight.has(user)) return
    retroInFlight.add(user)
    const structuredPass = retroEnrichTimelineEntries(user, {
      enrich: retroEnricher,
      listUnenriched: listUnenrichedAurbodaEntries,
      recordTransientFailure: markEnrichTransientFailure,
      save: setTimelineEntryStructured,
    })
    // Reply/Mention backfill for entries ingested before #1060 tracked them —
    // re-fetches a few objects per read so legacy replies stop rendering as
    // top-level cards.
    const replyPass = backfillReplyLinks(user, ownActorUri(webHost, user), {
      fetchObject: async (objectUri) =>
        (
          await safeFetchGet(objectUri, {
            headers: { Accept: 'application/activity+json, application/ld+json; q=0.9' },
          }).catch(() => null)
        )?.data ?? null,
      listUnchecked: listReplyUncheckedEntries,
      markChecked: markTimelineEntryReplyChecked,
      saveReplyInfo: setTimelineEntryReplyInfo,
    })
    void Promise.allSettled([structuredPass, replyPass])
      .then((results) => {
        for (const r of results) {
          if (r.status === 'rejected') {
            console.warn(`⚠️ timeline retro pass failed for ${user}:`, r.reason)
          }
        }
      })
      .finally(() => retroInFlight.delete(user))
  }
  const onDeliverError = (op: string, user: string, postId: string) => (err: unknown) =>
    console.error(`⚠️ feed ${op} delivery failed for ${user}/${postId}:`, err)
  const revokeUnsharedStamps = (user: string, post: FeedPostRecord): void => {
    void revokeQuoteStamps(feedDeps, user, post).catch(onDeliverError('quote stamp revoke', user, post.id))
  }
  const feedDeliver: FeedDeliver = withoutParticipantsDelivery({
    // Expand the already-resolved activity to its merged span so the delivered
    // Note reports what the user shared, not just the anchor sub-activity (#881).
    created: (user, post, activity) => {
      void (async () => {
        const resolved = await expandFeedActivityWindow(user, activity)
        await deliverFeedPost(feedDeps, user, post, resolved)
      })().catch(onDeliverError('create', user, post.id))
    },
    // Articles and activities share the Note object id, so a deleted post of
    // either kind tombstones there — one path.
    deleted: (user, post, stamps) => {
      void deliverFeedDelete(feedDeps, user, post).catch(onDeliverError('delete', user, post.id))
      void deliverQuoteStampDeletes(feedDeps, user, stamps).catch(
        onDeliverError('quote stamp delete', user, post.id),
      )
    },
    // Resolve the (merged-span) activity inside the fire-and-forget boundary so a
    // lookup failure never bubbles into the (already-committed) edit's response.
    updated: (user, post, droppedMentions) => {
      revokeUnsharedStamps(user, post)
      void (async () => {
        if (!post.activity_id) return
        const activity = await resolveFeedActivity(user, post.activity_id)
        if (activity) await deliverFeedUpdate(feedDeps, user, post, activity, droppedMentions)
      })().catch(onDeliverError('update', user, post.id))
    },
    // Articles fan out as a Create{Note}/Update{Note} built purely from stored
    // content (no activity to resolve). Best-effort, same as the activity path.
    createdArticle: (user, post) => {
      const article = toDeliverableArticle(post)
      if (article) {
        void deliverFeedArticlePost(feedDeps, user, article).catch(onDeliverError('create', user, post.id))
      }
    },
    updatedArticle: (user, post, droppedMentions) => {
      revokeUnsharedStamps(user, post)
      const article = toDeliverableArticle(post)
      if (article) {
        void deliverFeedArticleUpdate(feedDeps, user, article, droppedMentions).catch(
          onDeliverError('update', user, post.id),
        )
      }
    },
    createdText: (user, post) => {
      const text = toDeliverableText(post)
      if (text) {
        void deliverFeedTextPost(feedDeps, user, text).catch(onDeliverError('create', user, post.id))
      }
    },
    updatedText: (user, post, droppedMentions) => {
      revokeUnsharedStamps(user, post)
      const text = toDeliverableText(post)
      if (text) {
        void deliverFeedTextUpdate(feedDeps, user, text, droppedMentions).catch(
          onDeliverError('update', user, post.id),
        )
      }
    },
    // Challenge invitations federate like articles: a self-contained Note (#994).
    createdChallenge: (user, post) => {
      const challenge = toDeliverableChallenge(post)
      if (challenge) {
        void deliverFeedChallengePost(feedDeps, user, challenge).catch(
          onDeliverError('create', user, post.id),
        )
      }
    },
    updatedChallenge: (user, post) => {
      revokeUnsharedStamps(user, post)
      const challenge = toDeliverableChallenge(post)
      if (challenge) {
        void deliverFeedChallengeUpdate(feedDeps, user, challenge).catch(
          onDeliverError('update', user, post.id),
        )
      }
    },
    // An exercise share federates as a Note whose content is resolved at delivery (#1398).
    createdExercise: (user, post) => {
      const exercise = toDeliverableExercise(post)
      if (exercise) {
        void deliverFeedExercisePost(feedDeps, user, exercise).catch(onDeliverError('create', user, post.id))
      }
    },
    updatedExercise: (user, post) => {
      revokeUnsharedStamps(user, post)
      const exercise = toDeliverableExercise(post)
      if (exercise) {
        void deliverFeedExerciseUpdate(feedDeps, user, exercise).catch(
          onDeliverError('update', user, post.id),
        )
      }
    },
    // A dashboard-period share federates as a Note resolved from its config snapshot (#1505).
    createdDashboard: (user, post) => {
      const dashboard = toDeliverableDashboard(post)
      if (dashboard) {
        void deliverFeedDashboardPost(feedDeps, user, dashboard).catch(
          onDeliverError('create', user, post.id),
        )
      }
    },
    updatedDashboard: (user, post) => {
      revokeUnsharedStamps(user, post)
      const dashboard = toDeliverableDashboard(post)
      if (dashboard) {
        void deliverFeedDashboardUpdate(feedDeps, user, dashboard).catch(
          onDeliverError('update', user, post.id),
        )
      }
    },
    // A reply federates like a challenge share — a self-contained Note — but
    // additionally to the inbox of the author it answers, who need not follow us.
    createdReply: (user, post, authorInbox) => {
      const reply = toDeliverableReply(post)
      if (reply) {
        void deliverFeedReplyPost(feedDeps, user, reply, authorInbox).catch(
          onDeliverError('create', user, post.id),
        )
      }
    },
    updatedReply: (user, post) => {
      revokeUnsharedStamps(user, post)
      const reply = toDeliverableReply(post)
      if (reply) {
        void deliverFeedReplyUpdate(feedDeps, user, reply).catch(onDeliverError('update', user, post.id))
      }
    },
  })
  feedUpdated = feedDeliver.updated
  const challengeThreadDeps = createThreadDeps({
    deliver: feedDeliver,
    notify: notifier.raiseBestEffort,
    webHost,
    ...threadFederation,
  })
  // Auto-share rules (#903): evaluate settled activities against enabled rules
  // after a stabilisation delay, publishing matches through the SAME
  // feedDeliver.created fan-out a manual share fires. The deps double as the
  // preview deps for the REST router and MCP tools.
  const autoshareDeps = createAutoshareDeps(feedDeliver.created, notifier)
  const skipAutoshareActivity = skipAutoshare(autoshareSkipDeps)
  const notificationActionRunner = runNotificationAction({
    get: notificationStore.get,
    handlers: {
      autoshare_pending: { skip: autosharePendingSkipHandler(skipAutoshareActivity) },
      check_in_due: checkInDueActionHandlers(checkInServiceDeps),
    },
    revise: notificationStore.revise,
  })
  const feedRefreshWindowDeps = createFeedRefreshWindowDeps(feedDeliver.updated)
  if (boss) {
    try {
      autoshareQueue = await createAutoshareQueue(boss, {
        announceWindow: (user, start, end, nextEvaluationAt) =>
          announceAutoshareWindow(user, start, end, autoshareDeps, nextEvaluationAt),
        evaluateWindow: (user, start, end, requeue) =>
          evaluateAutoshareWindow(user, start, end, { ...autoshareDeps, requeue }),
        refreshWindow: (user, start, end, requeue) =>
          refreshChangedSharesInWindow(user, start, end, { ...feedRefreshWindowDeps, requeue }),
      })
    } catch (error) {
      console.error('Failed to initialize auto-share queue:', error)
    }
  }
  if (!autoshareQueue) {
    console.warn('⚠️ Auto-share evaluation disabled (no job queue)')
  }
  if (boss) {
    try {
      const analyseDeps = createTrackAnalyseStepDeps(activityNotifier)
      trackAnalyseQueue = await createTrackAnalyseQueue(boss, {
        analyse: (user, activityId) => analyseTrack(user, activityId, analyseDeps),
      })
      trackBackfillQueue = await createTrackBackfillQueue(boss, {
        ...defaultTrackBackfillJobDeps,
        notify: activityNotifier,
      })
    } catch (error) {
      console.error('Failed to initialize track queues:', error)
    }
  }
  if (!trackBackfillQueue) {
    console.warn('⚠️ Activity track backfill disabled (no job queue) - run it on demand')
  }
  // Tell followers' servers the profile changed — they cache the avatar and name
  // and refresh them only on an Update{Person} or a changed icon URL.
  const onProfileChanged = (user: string): void => {
    deliverActorUpdate(feedDeps, user).catch((error) =>
      console.warn(`⚠️ actor Update delivery failed for ${user}:`, error),
    )
  }
  const onHrSettingsChanged = (user: string): void => {
    void trackBackfillQueue?.enqueue(user, 0, { recomputeFeatures: true })
  }
  setGarminFollowedZonesChanged(onHrSettingsChanged)
  // Source enrichment (#1080): a Health Connect session from Garmin or Gravl
  // triggers that provider's own sync for it, so the row Health Connect just
  // created gets its sets / detail within minutes instead of at the next poll.
  let sourceEnrichQueue: SourceEnrichQueue | null = null
  if (boss) {
    try {
      sourceEnrichQueue = await createSourceEnrichQueue(boss, {
        enrichGravl: (user, workoutId) => enrichGravlWorkout(user, gravl, workoutId),
        garminDetailPending: async (user, garminActivityId) => {
          if (chooseGarminSource('activityDetail', await getGarminConnections(user)) === null) return false
          if (await garmin.pushDelivers(user, 'activities')) return false
          const row = await findActivityByExternalId(
            user,
            'garmin',
            garminActivityExternalId(garminActivityId),
          )
          return row != null && row.data?.detail_synced !== true
        },
        isGarminConnected: (user) => hasGarminConnection(user),
        isGravlConnected: async (user) => (await gravl.connectionKind(user)) !== null,
        onEnriched: (user) => activityNotifier(user, '*', new Date(Date.now() - 86_400_000), new Date()),
        syncGarmin: async (user, dataType) => {
          await syncGarminDataTypeAutomatically(user, garmin, dataType, {
            onDetailSynced: onActivityDetailSynced,
            onTrackWritten,
          })
        },
      })
    } catch (error) {
      console.error('Failed to initialize source enrichment queue:', error)
    }
  }
  if (!sourceEnrichQueue) {
    console.warn(
      '⚠️ Source enrichment disabled (no job queue) - Health Connect arrivals wait for the next poll',
    )
  }

  // Garmin pushes (#1806) and their connection notices are processed from durable queues, so a
  // restart between the answer and the processing loses nothing. Without pg-boss they are
  // processed in this process.
  const processGarminPush = createGarminPushProcessor({
    garminOAuth,
    isReadOnly,
    onActivityDetailSynced,
    onActivitySynced: activityNotifier,
    onTrackWritten,
  })
  const onGarminPushError = (error: unknown) =>
    console.error('Garmin push: processing failed:', error instanceof Error ? error.message : error)
  const garminProcessors = {
    lifecycle: createGarminLifecycleProcessor({ centralDb, garminOAuth }),
    push: processGarminPush,
  }
  let garminPushQueue: GarminPushQueue = inProcessGarminPushQueue(garminProcessors, onGarminPushError)
  if (boss) {
    try {
      garminPushQueue = await createGarminPushQueue(boss, garminProcessors)
    } catch (error) {
      console.error('Failed to initialize the Garmin push queue:', error)
    }
  }
  const reprocessGarminPushesForUser = (user: string, since?: Date) =>
    reprocessGarminPushes(
      {
        enqueue: (job) => garminPushQueue.enqueue(job),
        listPushRecordKeys: (owner, from) =>
          listRawRecordKeysReceivedSince(owner, 'garmin', 'garmin_push_', from),
        now: () => new Date(),
      },
      user,
      since,
    )

  if (boss) {
    try {
      const strengthScoreMetricsDeps = defaultStrengthScoreMetricsDeps()
      const ffmiMetricsDeps = defaultFfmiMetricsDeps()
      const fitnessScoreMetricDeps = defaultFitnessScoreMetricDeps()
      const workoutEffortsDeps = defaultWorkoutEffortsDeps()
      const challengeUpdatesDeps = createChallengeUpdatesDeps(challengeThreadDeps)
      strengthScoreQueue = await createStrengthScoreQueue(boss, {
        isReadOnly,
        listUsers: () => listUserNames(userDb),
        // The fitness score goes after the metrics its scorecard rows may read, and the posts about what
        // got better after everything a challenge is scored on.
        refresh: refreshComputedMetrics([
          {
            label: 'Fat-free mass index metrics',
            refresh: (user) => refreshFfmiMetrics(user, ffmiMetricsDeps),
          },
          {
            label: 'Strength score metrics',
            refresh: (user) => refreshStrengthScoreMetrics(user, strengthScoreMetricsDeps),
          },
          {
            label: 'Workout effort metrics',
            refresh: (user) => refreshWorkoutEfforts(user, workoutEffortsDeps),
          },
          {
            label: 'Fitness score metric',
            refresh: (user) => refreshFitnessScoreMetric(user, fitnessScoreMetricDeps),
          },
          {
            label: 'Challenge updates',
            refresh: (user) => postChallengeUpdates(challengeUpdatesDeps, user),
          },
        ]),
      })
    } catch (error) {
      console.error('Failed to initialize strength score metrics queue:', error)
    }
  }
  if (!strengthScoreQueue) {
    console.warn('⚠️ Strength score metrics disabled (no job queue) - they will not be stored or updated')
  }

  // Background polling (#1042): every 5 minutes, sync whatever each user's
  // `sync_intervals` says is due, through the same sync provider queries use.
  if (boss) {
    try {
      await createSyncScheduler(boss, {
        backfillGarminHistory: (user) => garminHistory.step(user),
        garminDataTypes,
        keepGarminOAuthFresh: (user) => garminOAuth.keepFresh(user),
        listUsers: () => listUserNames(userDb),
        remindGarminKey: remindGarminKey(defaultGarminKeyReminderDeps(notifier.raiseBestEffort)),
        sync: syncProvider,
      })
    } catch (error) {
      console.error('Failed to initialize sync scheduler:', error)
    }
  }

  if (boss) {
    const goalStreakDeps = defaultGoalStreakNotificationDeps()
    const scorecardReminderDeps = defaultScorecardReminderDeps()
    const strengthPlanReminderDeps = defaultStrengthPlanReminderDeps()
    try {
      await createReminderScheduler(boss, {
        listUsers: () => listUserNames(userDb),
        raiseDue: (user) => raiseDueReminders(reminderDeps, user),
        raiseDueCheckIns: (user) => raiseDueCheckIns(checkInServiceDeps, user),
        raiseGoalRanges: (user) => raiseGoalOutOfRangeNotifications(goalStreakDeps, user),
        raiseGoalStreaks: (user) => raiseGoalStreakNotifications(goalStreakDeps, user),
        raiseImportantDates: (user) => raiseDueImportantDates(defaultPeopleDeps(), user),
        raiseScorecardRetests: (user) => raiseScorecardRetests(scorecardReminderDeps, user),
        raiseStrengthPlans: (user) => raiseStrengthPlanReminders(strengthPlanReminderDeps, user),
        stopOverdueTimers: (user) => stopOverdueTimers(user, activityNotifier),
      })
    } catch (error) {
      console.error('Failed to initialize reminder scheduler:', error)
    }
  } else {
    console.warn('⚠️ Reminders disabled (no job queue)')
  }

  if (boss) {
    try {
      await createSyncAlertsScheduler(boss, {
        listUsers: () => listUserNames(userDb),
        raiseSyncAlerts: raiseSyncAlerts(
          defaultSyncAlertDeps({ isReadOnly, raiseBestEffort: notifier.raiseBestEffort }),
        ),
      })
    } catch (error) {
      console.error('Failed to initialize sync alerts scheduler:', error)
    }
    try {
      await createSyncAlertsScheduler(
        boss,
        {
          listUsers: () => listUserNames(userDb),
          raiseSyncAlerts: raiseHealthConnectStreamAlerts(
            defaultHealthConnectStreamAlertDeps({ isReadOnly, raiseBestEffort: notifier.raiseBestEffort }),
          ),
        },
        'health-connect-stream-alerts',
      )
    } catch (error) {
      console.error('Failed to initialize Health Connect stream alerts scheduler:', error)
    }
  }

  if (boss) {
    try {
      await createPlanNotificationScheduler(boss, {
        getAdmins: centralDb.getAdmins,
        listAccounts: centralDb.listUserAccounts,
        notifyAdminsOfTrialExpiry: notifyAdminsOfTrialExpiry({
          getAdmins: centralDb.getAdmins,
          raiseBestEffort: notifier.raiseBestEffort,
        }),
        raise: notifier.raise,
        readBilling: () => readBillingSettings(centralDb),
        sendAccountEmail: mailer.sendAccountEmail,
        webHost,
      })
    } catch (error) {
      console.error('Failed to initialize plan notifications:', error)
    }
  }

  if (boss) {
    try {
      await createApiTokenExpiryScheduler(boss, {
        centralDb,
        clearNotice: clearApiTokenNotice(notifier),
        isDeletedUser,
        now: () => new Date(),
        raiseBestEffort: notifier.raiseBestEffort,
      })
    } catch (error) {
      console.error('Failed to initialize API token expiry:', error)
    }
  }

  const webPush = createWebPush({
    auth,
    getVapidKeys: () => centralDb.getOrCreateVapidKeys(),
    sessionsValidFrom: sessionsValidFrom.get,
    webHost,
  })
  if (boss && webPush.enabled) {
    try {
      const webPushQueue = await createWebPushQueue(boss, {
        deliver: (user, notificationId, options) =>
          webPush.deliverNotification(user, notificationId, options),
      })
      setNotificationPushEnqueuer(webPushQueue.enqueue)
    } catch (error) {
      console.error('Failed to initialize Web Push queue:', error)
    }
  } else if (!webPush.enabled) {
    console.info(`🔔 Browser push off: WEB_HOST (${webHost}) is not HTTPS`)
  }

  // Challenge completion: a scheduled sweep over every user's hosted challenges
  // that closed (grace period ago) posts the final standings — winners tagged —
  // to the host's feed through the SAME challenge fan-out a manual share uses.
  if (boss) {
    try {
      await createChallengeResultsQueue(boss, {
        sweep: async () => {
          const published = await publishFinishedChallengeResults({
            claim: markChallengeResultPublished,
            admitToThread: (user, post) => syncThreadEntryForPost(challengeThreadDeps, user, post),
            claimFinish: markChallengeFinishNotified,
            createPost: createChallengePost,
            deliver: feedDeliver.createdChallenge,
            listAwaiting: listChallengesAwaitingResult,
            listAwaitingFinish: listChallengesAwaitingFinishNotice,
            listUsers: () => listUserNames(userDb),
            notifyFinished: notifyHostedChallengeFinished({
              listMembers: listChallengeMembers,
              raiseBestEffort: notifier.raiseBestEffort,
              webHost,
            }),
            standings: (user, challenge) => getChallengeStandings(user, challenge, { refresh: true }),
            webHost,
          })
          await notifyFinishedParticipations({
            claim: markParticipationFinishNotified,
            listAwaiting: listParticipationsAwaitingFinishNotice,
            listUsers: () => listUserNames(userDb),
            raiseBestEffort: notifier.raiseBestEffort,
            readHost: (participation) =>
              readRemoteHost(createJoinedChallengeDeps(), participation.challenge_url),
            updateEnd: (user, id, endTs) => updateChallengeParticipationSnapshot(user, id, { end_ts: endTs }),
            webHost,
          })
          return published
        },
      })
    } catch (error) {
      console.error('Failed to initialize challenge result sweep:', error)
    }
  } else {
    console.warn('⚠️ Challenge winner announcements disabled (no job queue)')
  }

  if (boss) {
    try {
      await createAuditLogPruneQueue(boss, {
        cleanupExpiredOAuth: () => centralDb.cleanupExpiredOAuth(),
        getRetentionDays: () => centralDb.getAuditLogRetentionDays(),
        listUsers: () => listUserNames(userDb),
        prune: pruneAuditLog,
        pruneDeductionRuleRuns,
        pruneDeletedNotes,
        pruneDeletedCheckIns: (user, retentionDays) =>
          purgeDeletedCheckIns(user, new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)),
        pruneDeletedPeople,
        pruneDeletedTestRuns: (user, retentionDays) =>
          purgeDeletedTestRuns(user, new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)),
        pruneLinkCards: () => centralDb.pruneLinkCards(new Date(Date.now() - LINK_CARD_RETENTION_MS)),
        pruneSyncedOutboundSync,
        pruneUsageBefore: (day) => centralDb.pruneUsageBefore(day),
      })
    } catch (error) {
      console.error('Failed to initialize audit log prune:', error)
    }
  } else {
    console.warn('⚠️ Scheduled audit log pruning disabled (no job queue)')
  }

  if (boss) {
    try {
      await createPublicTagPruneQueue(boss, {
        followedTags: () => readInstanceFollowedTags(centralDb),
        officialFeedKeep: async () => {
          const feed = await readOfficialFeedSetting(centralDb)
          return { handles: officialRemoteHandles(feed), tags: feed.tags }
        },
        onRefollowError: (error) => console.error('⚠️ Nightly tag follow re-apply failed:', error),
        prune: (olderThan, keep) => centralDb.prunePublicTagPosts(olderThan, keep),
        pruneNotTagged: (tags) => centralDb.prunePublicTagPostsNotTagged(tags),
        refollow: (tags) => publicTagActions.apply(tags),
        retentionDays: () => readPublicTagRetentionDays(centralDb),
      })
    } catch (error) {
      console.error('Failed to initialize public tag page prune:', error)
    }
  }

  if (boss && queuedDelivery != null) {
    try {
      await createDeadServerSweepQueue(boss, {
        audit: (user, message, details) => auditInfo(user, 'data', message, details),
        listDeadHosts: () => centralDb.listDeadDeliveryHosts(),
        listUsers: () => listUserNames(userDb),
        markFollowersRemoved: (host) => centralDb.markDeadHostFollowersRemoved(host),
        removeFollowersOnHost: removeFeedFollowersOnHost,
      })
    } catch (error) {
      console.error('Failed to initialize the dead server sweep:', error)
    }
  }

  // The network-requiring follow operations, bound to the same federation +
  // origin, shared by the REST following router and the MCP follow tools.
  const followActions: FollowActions = {
    follow: (user, handle) => followActor(feedDeps, user, handle),
    followTag: (user, tag) => followTag(feedDeps, user, tag),
    unfollow: (user, id) => unfollowActor(feedDeps, user, id),
    resolve: (user, handle) => resolveActorHandle(feedDeps, user, handle),
    unfollowTag: (user, tag) => unfollowTag(feedDeps, user, tag),
  }
  const reactionActions = createReactionActions(feedDeps, feedDeliver)
  const resolveFediverse = createFediverseResolver(feedDeps)
  const postUpdateResender = createPostUpdateResender({
    deliver: (user, post) => deliverPostUpdate(feedDeps, user, post),
    listPosts: listPublicFeedPosts,
    listUsers: () => listUserNames(userDb),
  })
  // The follower-management operations (approve/reject a follow request), sharing
  // the same federation + origin. Approve returns the serialised follower.
  const followerActions: FollowerActions = {
    approve: async (user, id) => {
      const record = await approveFollower(feedDeps, user, id)
      return record ? serializeFollower(record) : null
    },
    reject: (user, id) => rejectFollower(feedDeps, user, id),
  }

  // Open challenges from followed peers, shared by REST and MCP. One instance
  // so the per-instance well-known memo is shared too.
  const discoverChallenges = createChallengeDiscovery(defaultChallengeDiscoveryDeps(webHost))

  // One preview, so REST and MCP share its cache of drawn figures.
  const previewArticle = createArticlePreviewer({ chartDeps: postChartDeps, webHost })
  // Handles typed in an article's prose resolve to mentions on publish and edit, REST and MCP alike.
  const articleMentions: ArticleMentionDeps = {
    resolveRemote: async (user, handle) => {
      const resolved = await resolveActorHandle(feedDeps, user, handle)
      return resolved.ok ? resolved.actor.actor_uri : null
    },
    userExists: (username) => userExists(userDb, username),
    webHost,
  }

  // Mounted before the global body parser, whose error would quote a body it cannot read.
  httpd.use(
    createMastodonApiRouter({
      audit: (user, message, details) => void auditInfo(user, 'data', message, details),
      domain: new URL(webHost).host,
      scopedAuth: createScopedAuth({ accountGate, isDeletedUser, oauth: { centralDb } }),
      statuses: createStatusDeps({
        articleMentions,
        deliver: feedDeliver,
        isDeletedUser,
        publishReply: createReplyPublisher(feedDeps, feedDeliver),
        thread: challengeThreadDeps,
        webHost,
      }),
      version: wellKnown.version,
    }),
  )

  // Mounted before the global body parser: the MCP router parses its own body
  // so it can trim tool-call arguments and keep JSON-RPC parse errors.
  // Stateless mode — no session tracking needed (tools only, no subscriptions)
  httpd.use(
    '/mcp',
    createMcpRouter(auth, {
      accountDeleter,
      accountEmail,
      accountGate,
      accountPlans,
      adminUsers,
      apiBaseUrl,
      autosharePreviewDeps: autoshareDeps,
      changelog,
      runNotificationAction: notificationActionRunner,
      skipAutoshare: skipAutoshareActivity,
      webPush,
      relayActions,
      oidcProviders: oidc.providers,
      signInSettings: oidc.signInSettings,
      postUpdateResender,
      centralDb,
      articleMentions,
      previewArticle,
      publicTagActions,
      publicTagModeration,
      requestDumpLink: dataExport.requestDumpLink,
      deductionQueue: deductionQueue ?? undefined,
      discoverChallenges,
      dropbox: dropboxService,
      wahoo: wahooService,
      nextcloud: nextcloudService,
      engineDeps,
      feedDeliver,
      threadFederation,
      followActions,
      followerActions,
      garmin,
      gravl,
      homeAssistant,
      isDeletedUser,
      onActivityDetailSynced,
      onActivityMutated: activityNotifier,
      onHrSettingsChanged,
      onNamedLocationsChanged,
      onProfileChanged,
      onTrackWritten,
      oura,
      reactionActions,
      resolveFediverse,
      reprocessGarminPushes: reprocessGarminPushesForUser,
      sessionRevocation,
      authorizeApiToken: apiTokenAuth.authorizeTools,
      retroEnrichTimeline,
      stravaQueue: stravaQueue ?? undefined,
      sync: syncProvider,
      syncHomeAssistant,
      tagActorHost,
      webHost,
      withings,
    }),
  )

  // ActivityPub federation (actor + WebFinger). Mounted BEFORE the JSON body
  // parser so Fedify owns the raw body of signed inbox POSTs. `gateFederation`
  // restricts it to federation-owned paths. `trust proxy` lets Fedify
  // reconstruct the external https URL from nginx's X-Forwarded-* headers, and
  // gives the rate limits the client's address. The default, `loopback`, trusts
  // the bundled nginx alone (proxy_pass http://127.0.0.1:3000): a direct remote
  // client isn't loopback, so it can't spoof them. `TRUST_PROXY` adds a proxy in
  // front of nginx (docs/docker.md).
  httpd.set('trust proxy', trustProxySetting(process.env.TRUST_PROXY))
  // The signed thread document of a hosted challenge, ahead of Fedify, which owns `/users/`.
  httpd.use(
    createChallengeThreadFederationRouter({
      signedActorOf: createSignedActorOf(feedFederation),
      webHost,
    }),
  )
  // Any representation will do for a wildcard or absent Accept on an actor URL,
  // and the default is the actor document: hand Fedify the type it serves.
  httpd.use(createActorAcceptNormalizer())
  httpd.use(gateFederation(integrateFederation(feedFederation, () => undefined)))

  // `410 Gone` Tombstone for dereferenced deleted objects. Mounted right after
  // the federation integration: when the object dispatcher returns null for a
  // since-deleted post, `@fedify/express` calls next(), and this catches it.
  httpd.use(createFeedTombstoneRouter({ getTombstone: getFeedTombstone, origin: webHost }))

  // An account is one with a per-user database — the same existence test the
  // background sweeps use — so an unknown actor keeps its 404. A post id of an
  // existing account redirects a browser to its permalink page.
  httpd.use(
    createActorHtmlRouter({
      origin: webHost,
      userExists: (username) => userExists(userDb, username),
    }),
  )

  // Upload URLs take the raw bytes with any content type, so the global JSON parser must not get
  // to a body sent as `application/json` first.
  const uploadHandlers = defaultUploadHandlers(webHost)
  httpd.use(
    '/uploads',
    createUploadRouter({
      findLive: findLiveUploadUrl,
      isDeletedUser,
      run: (user, url, buffer) =>
        runUpload(user, url, buffer, {
          announcedChallengeUrls,
          apiBaseUrl,
          handlers: uploadHandlers,
          onProfileChanged,
          webHost,
        }),
      spend: spendUploadUrl,
      userExists: (username) => userExists(userDb, username),
    }),
  )

  // Scrobbler apps' own protocols, authenticated with an API token in the request; ahead of the
  // global parser so their routers' smaller body limits and protocol-shaped body errors apply.
  const scrobbleReceiverDeps = {
    listScrobbles: (user: string, page: ScrobblePageParams) => getScrobblePage(user, page),
    onActivitySynced: activityNotifier,
    readOnlyRefusal: (user: string) => safeRefusal(accountGate, user),
    authorizeApiToken: apiTokenAuth.authorize,
    scrobbleSpan: (user: string) => getScrobbleSpan(user),
    storeScrobbles: (user: string, scrobbles: Scrobble[]) =>
      storeScrobbles(defaultScrobbleStoreDeps, user, scrobbles),
  }
  httpd.use('/listenbrainz', createListenBrainzRouter(scrobbleReceiverDeps))
  httpd.use('/audioscrobbler', createAudioscrobblerRouter(scrobbleReceiverDeps))

  // Ahead of the global parser, which skips a body already parsed: Garmin pushes can be large,
  // and Strava's 64-bit ids need the lossless parse.
  httpd.use('/webhooks/garmin', garminPushBodyParser(garminPushToken(sessionSecret)))
  httpd.use('/webhooks/strava', stravaWebhookBodyParser(stravaWebhookPathToken(sessionSecret)))
  httpd.use('/webhooks/oura', ouraWebhookBodyParser())
  httpd.use('/webhooks/wahoo', json({ limit: '64kb' }))
  httpd.use(json({ limit: '10mb' }))

  httpd.use(createAuditLogMiddleware(bearerAuth, isDeletedUser))
  httpd.use(createUsageMiddleware(recordUsage))

  const authMiddleware = createAuthMiddleware(bearerAuth, unauthorized, isDeletedUser, accountGate)
  const adminMiddleware = createAdminMiddleware(centralDb, unauthorized, forbidden)
  const serviceRole = process.env.PGUSER

  registerAuthRoutes({
    androidApp: androidApp?.app ?? null,
    httpd,
    auth,
    authMiddleware,
    centralDb,
    clearApiTokenNotice: clearApiTokenNotice(notifier),
    confirmations,
    confirmationWait,
    confirmationWays,
    failedLogins: rateLimits.failedLogins,
    invitationAuth,
    passwordOnly,
    serviceRole,
    sessionRevocation,
    signupBudget,
    userDb,
    startEmailVerification,
    unauthorized,
    userExists: (username) => userExists(userDb, username),
  })

  mountSyncRouter({
    httpd,
    authMiddleware,
    centralDb,
    oura,
    garmin,
    gravl,
    withings,
    syncHomeAssistant,
    stravaQueue,
    calorieQueue,
    sourceEnrichQueue,
    activityNotifier,
    onActivityDetailSynced,
    onTrackWritten,
    reprocessGarminPushes: reprocessGarminPushesForUser,
    dropbox: dropboxService,
    wahoo: wahooService,
    nextcloud: nextcloudService,
  })

  registerOAuthRoutes({
    httpd,
    authMiddleware,
    centralDb,
    garmin,
    garminOAuth,
    garminPersonal,
    gravl,
    oura,
    strava,
    dropbox,
    dropboxService,
    withings,
    wahoo,
    wahooService,
  })

  if (stravaQueue) {
    const ensureStravaWebhook = setupStravaWebhook({
      httpd,
      apiBaseUrl,
      sessionSecret,
      centralDb,
      stravaQueue,
      getStravaCredentials,
      isReadOnly,
    })
    postListenCallbacks.push(ensureStravaWebhook)
  }

  setupGarminPush({
    centralDb,
    httpd,
    isReadOnly,
    pushQueue: garminPushQueue,
    sessionSecret,
  })

  setupWahooWebhook({ centralDb, httpd, importDeps: wahooImportDeps, isReadOnly })

  const withingsWebhook = setupWithingsWebhook({
    centralDb,
    httpd,
    isReadOnly,
    onActivitySynced: activityNotifier,
    withings,
  })

  const ouraWebhookManager = await setupOuraWebhook({
    httpd,
    apiBaseUrl,
    centralDb,
    oura,
    getOuraCredentials,
    isReadOnly,
  })

  const fetchPage = createGuardedFetch({ truncate: true })
  configureLinkCards(
    createLinkCards({ fetchCard: (url) => fetchLinkCard(url, { fetch: fetchPage }), store: centralDb }),
  )

  let geocodeQueue: Awaited<ReturnType<typeof createGeocodeQueue>> | null = null
  if (boss) {
    try {
      geocodeQueue = await createGeocodeQueue(boss, { updateDetectedLocation })
    } catch (error) {
      console.error('Failed to initialize geocode queue:', error)
    }
  }
  if (!geocodeQueue) {
    console.warn('⚠️ Geocoding disabled - detected locations will not be reverse geocoded')
  }

  // Create detection trigger with geocode queue. The proactive
  // location_visit materialization piggy-backs on this same debounced
  // post-GPS-ingestion path (see #654).
  const detectionTrigger: DetectionTrigger = createDetectionTrigger({
    geocodeQueue,
    getDetectedLocationById,
    getLastFixBefore,
    getNamedLocations,
    getPlaceVisits,
    insertActivities,
    runDetectionForUser,
    softDeleteActivitiesCoveredBy,
  })
  triggerDetectionForUser = (user) => detectionTrigger.triggerDetectionForUser(user)

  httpd.use(
    '/ownTracks',
    createOwnTracksRouter({
      failedLogins: rateLimits.failedLogins,
      insertLocation,
      insertPlace,
      loginToUserDb,
      authorizeApiToken: apiTokenAuth.authorize,
      serviceRole,
      userExists: (username) => userExists(userDb, username),
      readOnlyRefusal: (user) => safeRefusal(accountGate, user),
      onLocationInserted: (user, time) => {
        detectionTrigger.triggerDetectionForUser(user)
        activityNotifier(user, '*', time, time)
      },
    }),
  )

  // Outside the routers that authenticate everything: the redeem, capabilities and health routes
  // are the Health Bridge app's, which has no Aurboda session.
  httpd.use(
    '/health-bridge',
    createHealthBridgeRouter({
      audit: (user, message, details) => auditInfo(user, 'auth', message, details),
      authMiddleware,
      ingest: createHealthBridgeIngestDeps({
        centralDb,
        enqueueCalorieComputation: async (user, start, end) => {
          if (calorieQueue) await calorieQueue.enqueueComputation(user, start, end)
          else void triggerCalorieComputation(user, start, end)
        },
        onActivitySynced: activityNotifier,
      }),
      pairing: { apiBaseUrl, centralDb, isDeletedUser, now: () => new Date() },
      readOnlyRefusal: (user) => safeRefusal(accountGate, user),
    }),
  )
  httpd.use('/health-bridge/v1/pairing/redeem', healthBridgeProtocolBodyErrors)
  httpd.use('/health-bridge/v1/batches', healthBridgeBatchBodyErrors)

  mountRestRouters({
    accountDeleter,
    adminSay: createAdminSay(bearerAuth, centralDb.isAdmin),
    accountEmail,
    accountPassword,
    accountRecovery,
    adminTestEmail: {
      mailer,
      testLimiter: createTokenBucketLimiter(RATE_LIMITS.admin_test_mails, Date.now),
    },
    startEmailVerification,
    accountPlans,
    sessionRevocation,
    signupBudget,
    activityNotifier,
    autosharePreviewDeps: autoshareDeps,
    runNotificationAction: notificationActionRunner,
    skipAutoshare: skipAutoshareActivity,
    webPush,
    adminMiddleware,
    dataExport,
    adminUsers,
    apiBaseUrl,
    garminPushUrl: garminPushUrl(apiBaseUrl, sessionSecret),
    infoPagesIndexable: infoPagesRule.indexable,
    confirmations,
    authMiddleware,
    androidApp,
    centralDb,
    changelog,
    deductionQueue,
    discoverChallenges,
    engineDeps,
    feedDeliver,
    threadFederation,
    followActions,
    followerActions,
    garmin,
    homeAssistant,
    dropbox: dropboxService,
    nextcloud: nextcloudService,
    httpd,
    postUpdateResender,
    articleMentions,
    previewArticle,
    invitationAuth,
    onActivityDetailSynced,
    onHrSettingsChanged,
    onNamedLocationsChanged,
    isReadOnly,
    onTrackWritten,
    relayActions,
    onProfileChanged,
    ouraWebhookManager,
    publicTagActions,
    publicTagModeration,
    reactionActions,
    resolveFediverse,
    retroEnrichTimeline,
    syncProvider,
    tagActorHost,
    liveHub,
    userDb,
    webAuthn,
    oidc,
    loginMethods,
    recordPasskeyCount: passwordOnly.recordPasskeyCount,
    waysIn,
    wayInChanged,
    webHost,
    webIndexPath,
    wellKnown,
  })

  // Sentry must be registered AFTER all controllers and BEFORE any other
  // error middleware. No-op if Sentry was not initialized.
  Sentry.setupExpressErrorHandler(httpd)

  httpd.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    const status = isHttpError(err) ? err.status : 500
    if (status >= 500) console.error(err)

    if (req.user) {
      const { details, message } = unhandledErrorAudit(req, err, status)
      auditError(req.user, 'system', message, details)
    }

    res.status(status).json(errorResponseBody(err, status))
  })

  const port = Number(process.env.PORT ?? 80)
  const server = httpd.listen(port, () => {
    console.info(`> Running on localhost:${port} (${process.uptime().toFixed(1)} s after process start)`)
    for (const cb of postListenCallbacks) {
      cb().catch((error) => void report('⚠️ Post-listen task failed:', error))
    }
  })

  const onSignal = createShutdownHandler({
    closeHttp: () => closeHttpServer(server),
    closePools: async () => {
      await usageRecorder.flushNow()
      await Promise.all([closeAllUserPools(), closeCentralDb(), userDb.end()])
    },
    exit: (code) => process.exit(code),
    log: (message) => console.info(message),
    logError: (message, error) => console.error(message, ...(error === undefined ? [] : [error])),
    now: () => Date.now(),
    startTimer: startUnrefTimer,
    stopJobs: async () => {
      const startedAt = Date.now()
      federationQueueAbort.abort()
      await withTimeout(federationQueueStopped, JOB_STOP_TIMEOUT_MS).catch(() =>
        console.warn(`⚠️ Federation deliveries still running after ${JOB_STOP_TIMEOUT_MS} ms`),
      )
      const remaining = JOB_STOP_TIMEOUT_MS - (Date.now() - startedAt)
      await boss?.stop({ graceful: true, timeout: Math.max(1000, remaining) })
    },
    stopTimers: () => {
      stopUsageFlushing()
      stopDeletedUsersRefresh()
      stopSessionsValidFromRefresh()
      detectionTrigger.clearPendingDetections()
      ouraWebhookManager?.shutdown()
      withingsWebhook.clearPendingWebhookSyncs()
    },
  })

  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)
}

// Failures outside a request — see `services/process-guards.ts` for why the
// rejection and exception paths deliberately differ.
const { report, reportAndExit } = installProcessGuards({
  capture: (error, hint) => Sentry.captureException(error, hint),
  exit: (code) => process.exit(code),
  flush: (timeoutMs) => Sentry.flush(timeoutMs),
  log: (label, error) => console.error(label, error),
})

// Anchored explicitly rather than relying on the guards above: `main()` rejecting
// is caught here, so it never surfaces as an unhandled rejection.
//
// Note the Sentry capture only lands for failures *after* `initSentry` — which
// runs behind `initializeCentralDb`, because the DSN lives in that database. The
// classic crash-loop (Postgres unreachable, migration failure, bad credentials)
// therefore reports to the container log only. Alerting on those would need a
// DSN bootstrapped from an env var before the DB is touched.
main().catch((error) => reportAndExit('💥 Startup failed:', error))
