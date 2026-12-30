import type { Request } from 'express'

import {
  type AccountEmailResponse,
  type AccountPlanResponse,
  type BaseResponse,
  type ChangePasswordBody,
  changePasswordBodySchema,
  type ChangePasswordResponse,
  type DeleteAccountBody,
  deleteAccountBodySchema,
  NO_ACCOUNT_RECORD_ERROR,
  NO_PASSWORD_TO_CHANGE_ERROR,
  type RemovePasswordBody,
  removePasswordBodySchema,
  type SendEmailVerificationResponse,
  type UpdateAccountEmailBody,
  updateAccountEmailBodySchema,
} from '@aurboda/api-spec'

import type { AccountDeleter } from '../services/account-deletion.ts'
import type { AccountPlans } from '../services/account-plan.ts'
import type { VerificationSendResult } from '../services/account-recovery.ts'
import type { PasswordAttempt, PasswordChanger, PasswordRemover } from '../services/password-change.ts'
import type { WaysIn } from '../services/ways-in.ts'

import { sendTooManyRequests } from '../api/rate-limit-middleware.ts'
import { sessionOnly } from '../api/session-only.ts'
import { accountDeletionStatus } from '../services/account-deletion.ts'
import { type AccountEmailDeps, getAccountEmail, setAccountEmail } from '../services/account-email.ts'
import { askingToken } from '../services/bearer-user.ts'
import { tooManyFailedLoginsMessage } from '../services/rate-limit.ts'
import { SIGNED_OUT_ERROR } from '../services/ways-in.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

const VERIFICATION_FAILURES: Record<
  Exclude<VerificationSendResult, 'sent' | 'already_verified'>,
  [number, string]
> = {
  failed: [502, 'The verification mail could not be sent; try again later'],
  no_email: [400, 'No email address is set'],
  not_configured: [409, 'This server does not send email'],
  rate_limited: [429, 'Too many verification mails in the last hour; try again later'],
}

export const WRONG_CURRENT_PASSWORD_ERROR = 'The current password is wrong'

export const PASSWORD_CHANGED_SIGNED_OUT_ERROR =
  'The password was changed, but you were signed out meanwhile. Sign in with the new password.'

export const PASSWORD_REMOVED_SIGNED_OUT_ERROR =
  'The password was removed, but you were signed out meanwhile. Sign in with a passkey or a sign-in provider.'

export const PASSWORD_CHANGE_OFF_ERROR =
  'Password sign-in is turned off on this server, so the password cannot be changed.'

export const NO_PASSWORD_TO_REMOVE_ERROR = 'This account has no password to remove'

export const ONLY_WAY_IN_ERROR =
  'Add a passkey or link a sign-in provider first: the password is your only way in.'

export interface AccountPasswordDeps {
  change: PasswordChanger
  remove: PasswordRemover
  /** Books a failed login for the request's client and the username, as `/login` does. */
  beginAttempt: (req: Request, username: string) => PasswordAttempt
  waysIn: Pick<WaysIn, 'changeSignedIn'>
}

export const createAccountRouter = (
  authMiddleware: AnyMiddleware,
  deleteAccount: AccountDeleter,
  accountPlans?: Pick<AccountPlans, 'getMyPlan'>,
  accountEmail?: AccountEmailDeps,
  accountPassword?: AccountPasswordDeps,
): TypedRouter => {
  const router = typedRouter()

  router.delete<Record<string, never>, BaseResponse, DeleteAccountBody>(
    '/',
    authMiddleware,
    sessionOnly,
    validateBody(deleteAccountBodySchema),
    async (req, res) => {
      const user = req.user!
      const result = await deleteAccount(user, { actor: user, confirmUsername: req.body.confirm_username })
      if (!result.ok) {
        res.status(accountDeletionStatus[result.error]).json({ error: result.message, success: false })
        return
      }
      res.json({ success: true })
    },
  )

  if (accountPlans) {
    router.get<Record<string, never>, AccountPlanResponse>('/plan', authMiddleware, async (req, res) => {
      res.json({ success: true, ...(await accountPlans.getMyPlan(req.user!)) })
    })
  }

  if (accountEmail) {
    router.get<Record<string, never>, AccountEmailResponse>('/email', authMiddleware, async (req, res) => {
      res.json({ ...(await getAccountEmail(accountEmail, req.user!)), success: true })
    })

    router.put<Record<string, never>, AccountEmailResponse | BaseResponse, UpdateAccountEmailBody>(
      '/email',
      authMiddleware,
      sessionOnly,
      validateBody(updateAccountEmailBodySchema),
      async (req, res) => {
        const result = await setAccountEmail(accountEmail, req.user!, req.body.email)
        if (!result.ok) return res.status(409).json({ error: result.error, success: false })
        const { email, email_enabled, recovery_available_at, verified } = result
        res.json({ email, email_enabled, recovery_available_at, success: true, verified })
      },
    )

    router.post<Record<string, never>, SendEmailVerificationResponse | BaseResponse>(
      '/email/verification',
      authMiddleware,
      async (req, res) => {
        const result = await accountEmail.sendVerification(req.user!)
        if (result === 'sent' || result === 'already_verified') {
          return res.json({ status: result, success: true })
        }
        const [status, error] = VERIFICATION_FAILURES[result]
        res.status(status).json({ error, success: false })
      },
    )
  }

  if (accountPassword) {
    router.post<Record<string, never>, ChangePasswordResponse | BaseResponse, ChangePasswordBody>(
      '/password',
      authMiddleware,
      sessionOnly,
      validateBody(changePasswordBodySchema),
      async (req, res) => {
        const user = req.user!
        const token = askingToken(req)
        const result = await accountPassword.waysIn.changeSignedIn(user, token, () =>
          accountPassword.change(user, req.body, () => accountPassword.beginAttempt(req, user), token),
        )
        if (result.ok) return res.json({ success: true, token: result.token })
        if (result.error === 'rate_limited') {
          const wait = result.retry_after_seconds
          return sendTooManyRequests(res, wait, tooManyFailedLoginsMessage(wait))
        }
        if (result.error === 'passwords_off') {
          return res.status(409).json({ error: PASSWORD_CHANGE_OFF_ERROR, success: false })
        }
        if (result.error === 'no_password') {
          return res.status(409).json({ error: NO_PASSWORD_TO_CHANGE_ERROR, success: false })
        }
        if (result.error === 'no_account') {
          return res.status(409).json({ error: NO_ACCOUNT_RECORD_ERROR, success: false })
        }
        if (result.error === 'signed_out') {
          const error = result.saved ? PASSWORD_CHANGED_SIGNED_OUT_ERROR : SIGNED_OUT_ERROR
          return res.status(401).json({ error, success: false })
        }
        res.status(401).json({ error: WRONG_CURRENT_PASSWORD_ERROR, success: false })
      },
    )

    router.delete<Record<string, never>, ChangePasswordResponse | BaseResponse, RemovePasswordBody>(
      '/password',
      authMiddleware,
      sessionOnly,
      validateBody(removePasswordBodySchema),
      async (req, res) => {
        const user = req.user!
        const token = askingToken(req)
        const result = await accountPassword.waysIn.changeSignedIn(user, token, () =>
          accountPassword.remove(user, req.body, () => accountPassword.beginAttempt(req, user), token),
        )
        if (result.ok) return res.json({ success: true, token: result.token })
        if (result.error === 'rate_limited') {
          const wait = result.retry_after_seconds
          return sendTooManyRequests(res, wait, tooManyFailedLoginsMessage(wait))
        }
        if (result.error === 'wrong_password') {
          return res.status(401).json({ error: WRONG_CURRENT_PASSWORD_ERROR, success: false })
        }
        if (result.error === 'signed_out') {
          const error = result.saved ? PASSWORD_REMOVED_SIGNED_OUT_ERROR : SIGNED_OUT_ERROR
          return res.status(401).json({ error, success: false })
        }
        const conflicts = {
          no_account: NO_ACCOUNT_RECORD_ERROR,
          no_password: NO_PASSWORD_TO_REMOVE_ERROR,
          only_way_in: ONLY_WAY_IN_ERROR,
        }
        res.status(409).json({ error: conflicts[result.error], success: false })
      },
    )
  }

  return router
}
