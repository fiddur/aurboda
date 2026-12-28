import {
  type BaseResponse,
  RECOVERY_REQUEST_MESSAGE,
  type RecoveryCompleteBody,
  recoveryCompleteBodySchema,
  type RecoveryCompleteResponse,
  type RecoveryRequestBody,
  recoveryRequestBodySchema,
  type RecoveryRequestResponse,
  type VerifyEmailBody,
  verifyEmailBodySchema,
} from '@aurboda/api-spec'

import type { AccountRecovery } from '../services/account-recovery.ts'

import { type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

export const INVALID_LINK_ERROR = 'This link is invalid, already used or expired'

export const EMAIL_IN_USE_ERROR =
  'Another account on this server has already confirmed this address. Log in to that account instead, or give this one another address in its Settings.'

export const RECOVERY_PASSWORD_OFF_ERROR =
  'Password sign-in is turned off on this server. Use the link to sign in, then add a passkey or link a sign-in provider.'

/**
 * The public targets of the emailed links, mounted at `/account`. REST only, like `/login`: the
 * token in the link is the credential. Rate-limited per client IP by `mountRateLimits`.
 */
export const createAccountRecoveryRouter = (recovery: AccountRecovery): TypedRouter => {
  const router = typedRouter()

  router.post<Record<string, never>, BaseResponse, VerifyEmailBody>(
    '/email/verify',
    validateBody(verifyEmailBodySchema),
    async (req, res) => {
      const outcome = await recovery.verifyEmail(req.body.token)
      if (outcome === 'in_use') return res.status(409).json({ error: EMAIL_IN_USE_ERROR, success: false })
      if (outcome === 'invalid_link') {
        return res.status(400).json({ error: INVALID_LINK_ERROR, success: false })
      }
      res.json({ success: true })
    },
  )

  router.post<Record<string, never>, RecoveryRequestResponse, RecoveryRequestBody>(
    '/recovery/request',
    validateBody(recoveryRequestBodySchema),
    (req, res) => {
      res.json({ message: RECOVERY_REQUEST_MESSAGE, success: true })
      void recovery.requestRecovery(req.body.identifier)
    },
  )

  router.post<Record<string, never>, RecoveryCompleteResponse | BaseResponse, RecoveryCompleteBody>(
    '/recovery/complete',
    validateBody(recoveryCompleteBodySchema),
    async (req, res) => {
      const result = await recovery.completeRecovery(req.body.token, req.body.new_password)
      if (!result.ok && result.error === 'passwords_off') {
        return res.status(409).json({ error: RECOVERY_PASSWORD_OFF_ERROR, success: false })
      }
      if (!result.ok) return res.status(400).json({ error: INVALID_LINK_ERROR, success: false })
      res.json({ is_admin: result.is_admin, token: result.token, username: result.username })
    },
  )

  return router
}
