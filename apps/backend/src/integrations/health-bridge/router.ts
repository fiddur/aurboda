import type {
  AccountReadOnlyResponse,
  BaseResponse,
  CreateHealthBridgePairingBody,
  CreateHealthBridgePairingResponse,
  HealthBridgeBatch,
  HealthBridgeBatchReceipt,
  HealthBridgeCapabilities,
  HealthBridgeDevicesResponse,
  HealthBridgeError,
  HealthBridgeHealth,
  HealthBridgePairingCompletion,
  HealthBridgeRedeemBody,
  HealthBridgeSleepBaselineConflict,
} from '@aurboda/api-spec'
import type { ErrorRequestHandler } from 'express'

import {
  createHealthBridgePairingBodySchema,
  HEALTH_BRIDGE_BATCH_SCHEMA_ID,
  HEALTH_BRIDGE_CAPABILITIES_SCHEMA_ID,
  healthBridgeBatchSchema,
  MAX_HEALTH_BRIDGE_BATCH_BYTES,
} from '@aurboda/api-spec'

import type { ReadOnlyRefusal } from '../../services/account-gate.ts'

import { sessionOnly } from '../../api/session-only.ts'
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
import { type HealthBridgeIngestDeps, ingestHealthBridgeBatch } from './ingest.ts'

export const MAX_REDEEM_BODY_BYTES = 4096

const INVALID: HealthBridgeError = { error: 'pairing_invitation_invalid' }
const UNAUTHORIZED: HealthBridgeError = { error: 'unauthorized' }
const INTERNAL: HealthBridgeError = { error: 'internal_error' }
const SOURCE_MISMATCH: HealthBridgeError = { error: 'source_principal_mismatch' }
const TOO_LARGE: HealthBridgeError = { error: 'payload too large' }
const NOT_A_BATCH: HealthBridgeError = {
  error: `payload does not match ${HEALTH_BRIDGE_BATCH_SCHEMA_ID} schema`,
}
const NOT_STORED: HealthBridgeError = { error: 'records could not be stored' }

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
  ingest: Omit<HealthBridgeIngestDeps, 'log'>
  readOnlyRefusal: (user: string) => Promise<ReadOnlyRefusal | null>
  log?: (message: string) => void
}

const withinRedeemSize = (contentLength: string | undefined): boolean => {
  if (contentLength === undefined || !/^\d+$/.test(contentLength)) return false
  return Number(contentLength) <= MAX_REDEEM_BODY_BYTES
}

const overBatchSize = (contentLength: string | undefined): boolean =>
  contentLength !== undefined &&
  /^\d+$/.test(contentLength) &&
  Number(contentLength) > MAX_HEALTH_BRIDGE_BATCH_BYTES

/** A storage error's code or class, never its message: a database message can quote a value of the batch. */
const errorKind = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string') return code
  return error instanceof Error ? error.name : 'unknown error'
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
  >(
    '/pairings',
    deps.authMiddleware,
    sessionOnly,
    validateBody(createHealthBridgePairingBodySchema),
    async (req, res) => {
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
    },
  )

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

  router.post<
    Record<string, never>,
    | HealthBridgeBatchReceipt
    | HealthBridgeError
    | HealthBridgeSleepBaselineConflict
    | AccountReadOnlyResponse,
    HealthBridgeBatch
  >('/v1/batches', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    try {
      const device = await resolveHealthBridgeDevice(deps.pairing, req.get('authorization'))
      if (!device) {
        res.status(401).set('WWW-Authenticate', 'Bearer').json(UNAUTHORIZED)
        return
      }
      const user = device.username
      if (overBatchSize(req.get('content-length'))) {
        log(`Health Bridge batch refused for ${user} (body size)`)
        res.status(413).json(TOO_LARGE)
        return
      }
      const refusal = await deps.readOnlyRefusal(user)
      if (refusal) {
        res.status(402).json({ ...refusal, success: false })
        return
      }
      const parsed = healthBridgeBatchSchema.safeParse(req.body)
      if (!parsed.success) {
        log(`Health Bridge batch refused for ${user} (schema, ${parsed.error.issues.length} issues)`)
        res.status(422).json(NOT_A_BATCH)
        return
      }
      const outcome = await ingestHealthBridgeBatch({ ...deps.ingest, log }, user, device, parsed.data)
      switch (outcome.kind) {
        case 'stored':
          res.status(202).json(outcome.receipt)
          return
        case 'source_principal_mismatch':
          log(`Health Bridge batch refused for ${user} (source principal mismatch)`)
          res.status(403).json(SOURCE_MISMATCH)
          return
        case 'sleep_baseline_conflict':
          log(`Health Bridge batch refused for ${user} (sleep baseline reset epoch conflict)`)
          res.status(409).json({
            error: 'sleep_baseline_reset_epoch_conflict',
            minimum_reset_epoch: outcome.minimum_reset_epoch,
          })
          return
        case 'invalid':
          log(`Health Bridge batch refused for ${user} (sleep baseline cursor)`)
          res.status(422).json(NOT_A_BATCH)
          return
      }
    } catch (error) {
      console.error('Health Bridge batch could not be stored:', errorKind(error))
      res.status(500).json(NOT_STORED)
    }
  })

  return router
}

/**
 * A batch the global JSON parser could not read (not JSON, or over its limit) never reaches the
 * router: this answers it in the protocol's shape. Mounted at the batches path, after the router.
 */
export const healthBridgeBatchBodyErrors: ErrorRequestHandler = (err, _req, res, next) => {
  const status = (err as { status?: unknown } | null)?.status
  if (status === 413) {
    res.status(413).json(TOO_LARGE)
    return
  }
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(422).json(NOT_A_BATCH)
    return
  }
  next(err)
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
