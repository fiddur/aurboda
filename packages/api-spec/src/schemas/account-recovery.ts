import { z } from 'zod'

import { accountPasswordSchema, loginResponseSchema } from './admin.ts'
import { baseResponseSchema } from './common.ts'

const emailLinkTokenSchema = z
  .string()
  .min(1)
  .max(200)
  .meta({ description: 'The token from the emailed link', example: 'r4nd0m-t0k3n' })

export const verifyEmailBodySchema = z
  .object({ token: emailLinkTokenSchema })
  .meta({ description: 'Confirms an account email address by its emailed link', id: 'VerifyEmailBody' })

export type VerifyEmailBody = z.infer<typeof verifyEmailBodySchema>

export const recoveryRequestBodySchema = z
  .object({
    identifier: z.string().trim().min(1).max(254).meta({
      description: 'A username, or an email address (one with `@`)',
      example: 'alice',
    }),
  })
  .meta({ description: 'Asks for a password reset or passkey recovery link', id: 'RecoveryRequestBody' })

export type RecoveryRequestBody = z.infer<typeof recoveryRequestBodySchema>

export const RECOVERY_REQUEST_MESSAGE = 'If an account with a verified email matches, a link is on its way.'

export const recoveryRequestResponseSchema = baseResponseSchema
  .extend({
    message: z.string().meta({
      description: 'The same message whatever the identifier matched, so it tells no accounts apart',
      example: RECOVERY_REQUEST_MESSAGE,
    }),
  })
  .meta({ id: 'RecoveryRequestResponse' })

export type RecoveryRequestResponse = z.infer<typeof recoveryRequestResponseSchema>

export const recoveryCompleteBodySchema = z
  .object({
    new_password: accountPasswordSchema.optional().meta({
      description:
        "The new password. Leave it out to sign in without changing the password (for adding a new passkey). Setting it ends the account's other session tokens (browsers, the Android app, `GET /auth/token` tokens); passkeys, linked sign-in providers, API tokens, MCP sign-ins and Health Bridge devices keep working. The answer's token is the new session.",
    }),
    token: emailLinkTokenSchema,
  })
  .meta({
    description: 'Uses a recovery link: sets a new password, or only signs in',
    id: 'RecoveryCompleteBody',
  })

export type RecoveryCompleteBody = z.infer<typeof recoveryCompleteBodySchema>

export const recoveryCompleteResponseSchema = loginResponseSchema
  .extend({ username: z.string().meta({ description: 'The account the link recovered' }) })
  .meta({
    description: "A recovery sign-in: `/login`'s answer, plus the username the link was for",
    id: 'RecoveryCompleteResponse',
  })

export type RecoveryCompleteResponse = z.infer<typeof recoveryCompleteResponseSchema>

export const changePasswordBodySchema = z
  .object({
    current_password: accountPasswordSchema.meta({ description: "The account's password now" }),
    new_password: accountPasswordSchema.meta({ description: 'The new password' }),
  })
  .meta({
    description: "Changes the signed-in account's password, given the current one",
    id: 'ChangePasswordBody',
  })

export type ChangePasswordBody = z.infer<typeof changePasswordBodySchema>

export const changePasswordResponseSchema = baseResponseSchema
  .extend({
    token: z.string().meta({
      description:
        'The new session token. Every other session token of the account no longer works, so the client replaces the one it holds with this one.',
    }),
  })
  .meta({ id: 'ChangePasswordResponse' })

export type ChangePasswordResponse = z.infer<typeof changePasswordResponseSchema>

export const removePasswordBodySchema = z
  .object({
    current_password: accountPasswordSchema.meta({ description: "The account's password now" }),
  })
  .meta({
    description:
      "Removes the signed-in account's password, given the current one; the account must have a passkey or a linked sign-in provider",
    id: 'RemovePasswordBody',
  })

export type RemovePasswordBody = z.infer<typeof removePasswordBodySchema>

export const NO_PASSWORD_TO_CHANGE_ERROR =
  'This account has no password yet; set one with a recovery link from the login page'

export const NO_ACCOUNT_RECORD_ERROR =
  "This account has no account record to store the change on; ask the server's admin"
