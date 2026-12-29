/**
 * Encapsulates the enable/disable/shutdown logic so it can be called
 * both at startup (from api.ts) and at runtime (from admin settings).
 *
 * Express does not support unmounting routes, so we always mount a
 * proxy handler at /webhooks/oura and delegate to the inner router
 * when enabled.
 */

import type { NextFunction, Request, Response } from 'express'

import { randomBytes } from 'node:crypto'

import type { OuraCredentialChange, OuraCredentialGetter } from '../integrations/oura/client.ts'
import type { OuraDataType } from '../integrations/oura/sync.ts'
import type { CentralDb } from './central-db.ts'

import { createOuraWebhookApi } from '../integrations/oura/webhook-api.ts'
import { createOuraWebhookRouter, type OuraWebhookRouter } from '../integrations/oura/webhook-router.ts'
import { createOuraWebhookService, type OuraWebhookService } from './oura-webhook-service.ts'

export interface OuraWebhookManagerDeps {
  centralDb: Pick<
    CentralDb,
    | 'getServerSetting'
    | 'setServerSetting'
    | 'getUsernameByOuraUserId'
    | 'upsertOuraWebhookSubscription'
    | 'getOuraWebhookSubscriptions'
    | 'deleteOuraWebhookSubscription'
    | 'deleteAllOuraWebhookSubscriptions'
  >
  getCredentials: OuraCredentialGetter
  syncOuraDataTypeForUser: (username: string, dataType: OuraDataType) => Promise<void>
  apiBaseUrl: string
}

export interface OuraWebhookManager {
  /** Whether Oura could reach the webhook, with the stored credentials or those about to replace them. */
  canEnable: (change?: OuraCredentialChange) => Promise<boolean>
  enable: () => Promise<void>
  disable: () => Promise<void>
  isEnabled: () => boolean
  handleWebhookRequest: (req: Request, res: Response, next: NextFunction) => void
  shutdown: () => void
}

export const createOuraWebhookManager = (deps: OuraWebhookManagerDeps): OuraWebhookManager => {
  let webhookRouter: OuraWebhookRouter | null = null
  let webhookService: OuraWebhookService | null = null
  let enabled = false

  const callbackUrl = `${deps.apiBaseUrl}/webhooks/oura`

  const canEnable = async (change?: OuraCredentialChange): Promise<boolean> => {
    try {
      const url = new URL(deps.apiBaseUrl)
      if (url.protocol !== 'https:') return false
    } catch {
      return false
    }
    try {
      await deps.getCredentials(change)
      return true
    } catch {
      return false
    }
  }

  const enable = async (): Promise<void> => {
    // Disable first if already enabled (clean swap)
    if (enabled) {
      await disable()
    }

    let verificationToken = await deps.centralDb.getServerSetting('oura_webhook_verification_token')
    if (!verificationToken) {
      verificationToken = randomBytes(32).toString('hex')
      await deps.centralDb.setServerSetting('oura_webhook_verification_token', verificationToken)
      console.info('Oura webhook: generated new verification token')
    }

    // Create webhook API client (reads current credentials from DB)
    const { clientId, clientSecret } = await deps.getCredentials()
    const webhookApi = createOuraWebhookApi({
      callbackUrl,
      clientId,
      clientSecret,
      verificationToken,
    })

    webhookRouter = createOuraWebhookRouter({
      getClientSecret: async () => {
        try {
          return (await deps.getCredentials()).clientSecret
        } catch (error) {
          console.error('Oura webhook: the client secret could not be read, so events are refused:', error)
          return null
        }
      },
      getUsernameByOuraUserId: (ouraUserId) => deps.centralDb.getUsernameByOuraUserId(ouraUserId),
      syncOuraDataTypeForUser: deps.syncOuraDataTypeForUser,
      verificationToken,
    })

    webhookService = createOuraWebhookService({
      createSubscription: (dataType, eventType) => webhookApi.createSubscription(dataType, eventType),
      deleteLocalSubscription: (id) => deps.centralDb.deleteOuraWebhookSubscription(id),
      deleteRemoteSubscription: (id) => webhookApi.deleteSubscription(id),
      getLocalSubscriptions: () => deps.centralDb.getOuraWebhookSubscriptions(),
      listRemoteSubscriptions: () => webhookApi.listSubscriptions(),
      renewSubscription: (id) => webhookApi.renewSubscription(id),
      upsertLocalSubscription: (sub) => deps.centralDb.upsertOuraWebhookSubscription(sub),
    })

    enabled = true

    // Initialize subscriptions in background
    webhookService.initSubscriptions().catch((error) => {
      console.error('Oura webhook: failed to initialize subscriptions:', error)
    })

    webhookService.startRenewalTimer()

    console.info(`Oura webhook: enabled at ${callbackUrl}`)
  }

  const disable = async (): Promise<void> => {
    if (!enabled) return

    if (webhookRouter) {
      webhookRouter.clearPendingWebhookSyncs()
    }
    if (webhookService) {
      webhookService.stopRenewalTimer()
    }

    try {
      await deps.centralDb.deleteAllOuraWebhookSubscriptions()
    } catch (error) {
      console.error('Oura webhook: failed to clean up subscriptions:', error)
    }

    webhookRouter = null
    webhookService = null
    enabled = false

    console.info('Oura webhook: disabled')
  }

  const handleWebhookRequest = (req: Request, res: Response, next: NextFunction): void => {
    if (!enabled || !webhookRouter) {
      res.status(404).json({ error: 'Oura webhook not enabled', success: false })
      return
    }
    webhookRouter(req, res, next)
  }

  const shutdown = (): void => {
    if (webhookRouter) {
      webhookRouter.clearPendingWebhookSyncs()
    }
    if (webhookService) {
      webhookService.stopRenewalTimer()
    }
    webhookRouter = null
    webhookService = null
    enabled = false
  }

  return {
    canEnable,
    disable,
    enable,
    handleWebhookRequest,
    isEnabled,
    shutdown,
  }

  function isEnabled(): boolean {
    return enabled
  }
}
