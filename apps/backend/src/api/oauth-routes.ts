import type { Express } from 'express'

import {
  type AuthActionResponse,
  type CompleteOAuthBody,
  completeOAuthBodySchema,
  type ConnectGarminPersonalKeyBody,
  connectGarminPersonalKeyBodySchema,
  type GarminLoginBody,
  garminLoginBodySchema,
  type GarminLoginResponse,
  type GarminMfaBody,
  garminMfaBodySchema,
  type OAuthConnectUrlResponse,
  type WithingsPushSubscribeResponse,
} from '@aurboda/api-spec'

import type { DropboxClient } from '../integrations/dropbox/client.ts'
import type { GarminOAuthClient } from '../integrations/garmin/oauth-client.ts'
import type { GarminClient } from '../integrations/garmin/source.ts'
import type { GravlClient } from '../integrations/gravl/client.ts'
import type { ouraClient } from '../integrations/oura/client.ts'
import type { StravaClient } from '../integrations/strava/client.ts'
import type { WahooClient } from '../integrations/wahoo/client.ts'
import type { WithingsClient } from '../integrations/withings/client.ts'

import { type GarminPersonalClient, GarminKeyRefusedError } from '../integrations/garmin/personal-client.ts'
import { readGarminPersonalKeyEnabled } from '../integrations/garmin/source.ts'
import { redactSecret } from '../services/redact.ts'

type OuraClient = ReturnType<typeof ouraClient>
import type { CentralDb } from '../services/central-db.ts'
import type { DropboxService } from '../services/dropbox.ts'
import type { OAuthCompletion, OAuthRefusal } from '../services/oauth-completion.ts'
import type { OAuth2Client } from '../services/oauth2-client.ts'
import type { WahooService } from '../services/wahoo.ts'
import type { AnyMiddleware } from '../typed-router.ts'

import { markNotificationsReadByType, resetSyncState, upsertOAuthToken } from '../db/index.ts'
import { auditError, auditInfo } from '../services/audit-log.ts'
import { pingWhenMarkedRead } from '../services/notifications.ts'
import { validateBody } from '../validation.ts'

/** What the signed-in page is told when a provider's sign-in cannot be finished. */
const oauthRefusals = (provider: string): Record<OAuthRefusal, { status: number; error: string }> => ({
  auth_failed: { error: `${provider} did not complete the connection. Try again.`, status: 400 },
  invalid_state: { error: `The ${provider} sign-in expired. Start it again.`, status: 400 },
  not_configured: { error: `${provider} sign-in is not set up on this server.`, status: 400 },
  wrong_user: {
    error: `This ${provider} sign-in was started from another Aurboda account. Start it again from this account.`,
    status: 403,
  },
})

interface OAuthRoutesDeps {
  httpd: Express
  authMiddleware: AnyMiddleware
  centralDb: CentralDb
  garmin: GarminClient
  garminOAuth: GarminOAuthClient
  garminPersonal: GarminPersonalClient
  gravl: GravlClient
  oura: OuraClient
  strava: StravaClient
  dropbox: Pick<DropboxClient, 'authCb' | 'complete' | 'getAuthorizeUrl'>
  dropboxService: Pick<DropboxService, 'disconnect'>
  withings: Pick<
    WithingsClient,
    'authCb' | 'complete' | 'disconnect' | 'getAuthorizeUrl' | 'isConnected' | 'subscribePush'
  >
  wahoo: Pick<WahooClient, 'authCb' | 'complete' | 'getAuthorizeUrl'>
  wahooService: Pick<WahooService, 'disconnect'>
  markNotificationsReadByType?: (user: string, type: string) => Promise<number>
}

export const registerOAuthRoutes = ({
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
  markNotificationsReadByType: markReadByType = pingWhenMarkedRead((user, type: string) =>
    markNotificationsReadByType(user, type),
  ),
}: OAuthRoutesDeps): void => {
  const completeRoute = (
    path: string,
    provider: string,
    complete: (user: string, code: string, state: string) => Promise<OAuthCompletion>,
  ) => {
    const refusals = oauthRefusals(provider)
    httpd.post<Record<string, never>, AuthActionResponse, CompleteOAuthBody>(
      path,
      authMiddleware,
      validateBody(completeOAuthBodySchema),
      async (req, res) => {
        const { code, state } = req.body
        const completion = await complete(req.user!, code, state)
        if (completion.ok) {
          res.json({ success: true })
          return
        }
        const { error, status } = refusals[completion.reason]
        res.status(status).json({ error, success: false })
      },
    )
  }

  /** connect, callback, complete and disconnect of an OAuth data source built on `createOAuth2Client`. */
  const registerOAuthProviderRoutes = (
    name: string,
    label: string,
    client: Pick<OAuth2Client, 'authCb' | 'complete' | 'getAuthorizeUrl'>,
    disconnect: (user: string) => Promise<void>,
  ) => {
    httpd.get(`/auth/${name}/connect`, authMiddleware, client.getAuthorizeUrl)
    httpd.get(`/auth/${name}cb`, client.authCb)
    completeRoute(`/auth/${name}/complete`, label, (user, code, state) => client.complete(user, code, state))
    httpd.post<Record<string, never>, AuthActionResponse>(
      `/auth/${name}/disconnect`,
      authMiddleware,
      async (req, res) => {
        try {
          await disconnect(req.user!)
          res.json({ success: true })
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Disconnect failed'
          res.status(500).json({ error: message, success: false })
        }
      },
    )
  }

  const clearGarminKeyReminders = async (user: string): Promise<void> => {
    try {
      await markReadByType(user, 'garmin_key_expiring')
    } catch (error) {
      auditError(user, 'auth', 'Could not mark Garmin key reminders read', { error: String(error) })
    }
  }

  const clearGarminHistoryNotices = async (user: string): Promise<void> => {
    try {
      await markReadByType(user, 'garmin_history')
    } catch (error) {
      auditError(user, 'auth', 'Could not mark Garmin history notifications read', { error: String(error) })
    }
  }

  httpd.get('/auth/oura/connect', authMiddleware, oura.getAuthorizeUrl)
  httpd.get('/auth/ouracb', oura.authCb)
  completeRoute('/auth/oura/complete', 'Oura', (user, code, state) => oura.complete(user, code, state))

  httpd.post<Record<string, never>, AuthActionResponse>(
    '/auth/oura/disconnect',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        await oura.disconnect(user)
        await resetSyncState(user, 'oura')
        await centralDb.deleteOuraUserMappingsByUsername(user)
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Disconnect failed'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  // Garmin Connect (login with credentials, tokens-only stored)
  httpd.post<Record<string, never>, GarminLoginResponse, GarminLoginBody>(
    '/auth/garmin/login',
    authMiddleware,
    validateBody(garminLoginBodySchema),
    async (req, res) => {
      const user = req.user!
      const { email, password } = req.body

      try {
        const result = await garmin.login(user, email, password)
        if ('mfa_required' in result) {
          res.json({ mfa_required: true, success: false })
        } else {
          res.json({ success: true })
        }
      } catch (error) {
        auditError(user, 'auth', 'Garmin login endpoint error', {
          error: redactSecret(String(error), password),
        })
        const message = error instanceof Error ? redactSecret(error.message, password) : 'Login failed'
        res.status(401).json({ error: message, success: false })
      }
    },
  )

  httpd.post<Record<string, never>, AuthActionResponse, GarminMfaBody>(
    '/auth/garmin/mfa',
    authMiddleware,
    validateBody(garminMfaBodySchema),
    async (req, res) => {
      const user = req.user!
      const { mfa_code } = req.body

      try {
        await garmin.verifyMfa(user, mfa_code)
        res.json({ success: true })
      } catch (error) {
        auditError(user, 'auth', 'Garmin MFA endpoint error', { error: String(error) })
        const message = error instanceof Error ? error.message : 'MFA verification failed'
        res.status(401).json({ error: message, success: false })
      }
    },
  )

  httpd.post<Record<string, never>, AuthActionResponse>(
    '/auth/garmin/disconnect',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        await garmin.disconnect(user)
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Disconnect failed'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  httpd.post<Record<string, never>, AuthActionResponse, ConnectGarminPersonalKeyBody>(
    '/auth/garmin/personal-key',
    authMiddleware,
    validateBody(connectGarminPersonalKeyBodySchema),
    async (req, res) => {
      const user = req.user!
      const { api_key, expires_at } = req.body
      if (!(await readGarminPersonalKeyEnabled(centralDb))) {
        res.status(403).json({
          error: 'Connecting a Garmin Personal API key is turned off on this server',
          success: false,
        })
        return
      }
      if (expires_at < new Date().toISOString().slice(0, 10)) {
        res.status(400).json({ error: 'The expiry date has already passed', success: false })
        return
      }

      try {
        await garminPersonal.connect(user, api_key, new Date(`${expires_at}T00:00:00Z`))
        auditInfo(user, 'auth', 'Garmin Personal API key connected', { expires_at })
        await clearGarminKeyReminders(user)
        res.json({ success: true })
      } catch (error) {
        if (error instanceof GarminKeyRefusedError) {
          auditError(user, 'auth', 'Garmin refused the Personal API key')
          res.status(401).json({ error: 'Garmin refused the key', success: false })
          return
        }
        const message = redactSecret(error instanceof Error ? error.message : String(error), api_key)
        auditError(user, 'auth', 'Garmin Personal API key connect failed', { error: message })
        res.status(502).json({ error: message, success: false })
      }
    },
  )

  httpd.post<Record<string, never>, AuthActionResponse>(
    '/auth/garmin/personal-key/disconnect',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        await garminPersonal.disconnect(user)
        await clearGarminKeyReminders(user)
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Disconnect failed'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  httpd.get<Record<string, never>, OAuthConnectUrlResponse>(
    '/auth/garmin/oauth/connect',
    authMiddleware,
    (req, res) => garminOAuth.getAuthorizeUrl(req, res),
  )
  httpd.get('/auth/garmincb', garminOAuth.authCb)

  completeRoute('/auth/garmin/oauth/complete', 'Garmin', async (user, code, state) => {
    const completion = await garminOAuth.complete(user, code, state)
    if (completion.ok) await clearGarminHistoryNotices(user)
    return completion
  })

  httpd.post<Record<string, never>, AuthActionResponse>(
    '/auth/garmin/oauth/disconnect',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        await garminOAuth.disconnect(user)
        await clearGarminHistoryNotices(user)
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Disconnect failed'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  // Strava (always registered — credentials checked dynamically)
  httpd.get('/auth/strava/connect', authMiddleware, strava.getAuthorizeUrl)
  httpd.get('/auth/stravacb', strava.authCb)
  completeRoute('/auth/strava/complete', 'Strava', (user, code, state) => strava.complete(user, code, state))

  httpd.post<Record<string, never>, AuthActionResponse>(
    '/auth/strava/disconnect',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        await upsertOAuthToken(user, { access_token: '', provider: 'strava' })
        await centralDb.deleteStravaAthleteMappingByUsername(user)
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Disconnect failed'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  registerOAuthProviderRoutes('dropbox', 'Dropbox', dropbox, (user) => dropboxService.disconnect(user))
  registerOAuthProviderRoutes('withings', 'Withings', withings, async (user) => {
    await withings.disconnect(user)
    await resetSyncState(user, 'withings')
  })

  httpd.post<Record<string, never>, WithingsPushSubscribeResponse>(
    '/auth/withings/subscribe',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      if (!(await withings.isConnected(user))) {
        res.status(400).json({ error: 'Withings is not connected', success: false })
        return
      }
      res.json({ push: await withings.subscribePush(user), success: true })
    },
  )

  registerOAuthProviderRoutes('wahoo', 'Wahoo', wahoo, (user) => wahooService.disconnect(user))

  // Gravl (OAuth + PKCE; always registered — credentials checked dynamically).
  // A personal token needs no route: it is a plain user setting.
  httpd.get('/auth/gravl/connect', authMiddleware, gravl.getAuthorizeUrl)
  httpd.get('/auth/gravlcb', gravl.authCb)
  completeRoute('/auth/gravl/complete', 'Gravl', (user, code, state) => gravl.complete(user, code, state))

  httpd.post<Record<string, never>, AuthActionResponse>(
    '/auth/gravl/disconnect',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        await gravl.disconnect(user)
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Disconnect failed'
        res.status(500).json({ error: message, success: false })
      }
    },
  )
}
