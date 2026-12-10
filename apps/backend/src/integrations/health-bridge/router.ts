import type {
  BaseResponse,
  CreateHealthBridgePairingBody,
  CreateHealthBridgePairingResponse,
  HealthBridgeCapabilities,
  HealthBridgeDevicesResponse,
  HealthBridgeError,
  HealthBridgeHealth,
  HealthBridgePairingCompletion,
  HealthBridgeRedeemBody,
} from '@aurboda/api-spec'
import type { ErrorRequestHandler } from 'express'

import {
  createHealthBridgePairingBodySchema,
  HEALTH_BRIDGE_BATCH_SCHEMA_ID,
  HEALTH_BRIDGE_CAPABILITIES_SCHEMA_ID,
} from '@aurboda/api-spec'

import {
  CREATE_PAIRING_ERRORS,
  createPairing,
  type HealthBridgePairingDeps,
  listDevices,
  redeemPairing,
  resolveHealthBridgeDevice,
  revokeDevice,
} from '../../services/health-bridge-pairing.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../../typed-router.ts'
import { validateBody } from '../../validation.ts'

export const MAX_REDEEM_BODY_BYTES = 4096

const INVALID: HealthBridgeError = { error: 'pairing_invitation_invalid' }
const UNAUTHORIZED: HealthBridgeError = { error: 'unauthorized' }
const INTERNAL: HealthBridgeError = { error: 'internal_error' }

const CAPABILITIES: HealthBridgeCapabilities = {
  batch_schema_id: HEALTH_BRIDGE_BATCH_SCHEMA_ID,
  nutrition_supported: false,
  schema_id: HEALTH_BRIDGE_CAPABILITIES_SCHEMA_ID,
}

const HEALTH: HealthBridgeHealth = {
  local_first_default: true,
  service: 'health-bridge-receiver',
  status: 'ok',
}

export interface HealthBridgeRouterDeps {
  authMiddleware: AnyMiddleware
  pairing: HealthBridgePairingDeps
  /** The account's audit log; never given a secret or a credential. */
  audit: (user: string, message: string, details: Record<string, unknown>) => void
  log?: (message: string) => void
}

const withinRedeemSize = (contentLength: string | undefined): boolean => {
  if (contentLength === undefined || !/^\d+$/.test(contentLength)) return false
  return Number(contentLength) <= MAX_REDEEM_BODY_BYTES
}

/**
 * The protocol routes answer the Health Bridge app's own shapes and catch their own errors, so
 * nothing reaches the global handler or Sentry with the request (its body holds the secret and
 * the credential, its header the credential).
 */
export const createHealthBridgeRouter = (deps: HealthBridgeRouterDeps): TypedRouter => {
  const router = typedRouter()
  const log = deps.log ?? ((message: string) => console.info(message))

  router.post<
    Record<string, never>,
    CreateHealthBridgePairingResponse | BaseResponse,
    CreateHealthBridgePairingBody
  >('/pairings', deps.authMiddleware, validateBody(createHealthBridgePairingBodySchema), async (req, res) => {
    const user = req.user!
    const result = await createPairing(deps.pairing, user, req.body)
    if (!result.ok) {
      res.status(400).json({ error: CREATE_PAIRING_ERRORS[result.reason], success: false })
      return
    }
    deps.audit(user, 'Health Bridge pairing created', {
      device_name: req.body.device_name ?? null,
      label: result.invitation.label,
    })
    res.json({
      expires_at: result.expires_at,
      invitation: result.invitation,
      link: result.link,
      success: true,
    })
  })

  router.get<Record<string, never>, HealthBridgeDevicesResponse>(
    '/devices',
    deps.authMiddleware,
    async (req, res) => {
      res.json({ devices: await listDevices(deps.pairing, req.user!), success: true })
    },
  )

  router.delete<{ id: string }, BaseResponse>('/devices/:id', deps.authMiddleware, async (req, res) => {
    const user = req.user!
    const revoked = await revokeDevice(deps.pairing, user, req.params.id)
    if (!revoked) {
      res.status(404).json({ error: 'Health Bridge device not found', success: false })
      return
    }
    deps.audit(user, 'Health Bridge device revoked', { id: revoked.id, name: revoked.name })
    res.json({ success: true })
  })

  router.get<Record<string, never>, HealthBridgeHealth>('/health', (_req, res) => {
    res.json(HEALTH)
  })

  router.post<
    Record<string, never>,
    HealthBridgePairingCompletion | HealthBridgeError,
    HealthBridgeRedeemBody
  >('/v1/pairing/redeem', async (req, res) => {
    if (!withinRedeemSize(req.get('content-length'))) {
      log('Health Bridge pairing refused (body size)')
      res.status(400).json(INVALID)
      return
    }
    try {
      const result = await redeemPairing(deps.pairing, req.body)
      if (!result.ok) {
        log(
          `Health Bridge pairing refused (${result.reason})${result.username ? ` for ${result.username}` : ''}`,
        )
        res.status(400).json(INVALID)
        return
      }
      log(`Health Bridge device paired for ${result.username}`)
      res.json(result.completion)
    } catch (error) {
      console.error('Health Bridge pairing failed:', error instanceof Error ? error.message : 'unknown error')
      res.status(500).json(INTERNAL)
    }
  })

  router.get<Record<string, never>, HealthBridgeCapabilities | HealthBridgeError>(
    '/v1/capabilities',
    async (req, res) => {
      res.set('Cache-Control', 'no-store')
      try {
        const device = await resolveHealthBridgeDevice(deps.pairing, req.get('authorization'))
        if (!device) {
          res.status(401).set('WWW-Authenticate', 'Bearer').json(UNAUTHORIZED)
          return
        }
        res.json(CAPABILITIES)
      } catch (error) {
        console.error(
          'Health Bridge device lookup failed:',
          error instanceof Error ? error.message : 'unknown error',
        )
        res.status(500).json(INTERNAL)
      }
    },
  )

  return router
}

/**
 * A body the global JSON parser could not read never reaches the router: this answers it in the
 * protocol's shape. Mounted at the redeem path, after the router.
 */
export const healthBridgeProtocolBodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
  const status = (err as { status?: unknown } | null)?.status
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(400).json(INVALID)
    return
  }
  next(err)
}
