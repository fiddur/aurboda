import { z } from 'zod'

import { CONFIRM_REQUIRED_CODE } from '../confirm.ts'
import { baseResponseSchema } from './common.ts'

export const confirmationProviderSchema = z
  .object({
    display_name: z.string().meta({ description: 'What the provider is called on this server' }),
    id: z.string().meta({ description: 'The provider id, as `POST /auth/oidc/{provider}/start` takes it' }),
    login_hint: z.string().nullable().meta({
      description: 'The email stored on the link, to tell the provider who signs in; null when it holds none',
    }),
  })
  .meta({
    description: 'An enabled sign-in provider the account is linked to',
    id: 'ConfirmationProvider',
  })

export type ConfirmationProvider = z.infer<typeof confirmationProviderSchema>

export const confirmationResponseSchema = baseResponseSchema
  .extend({
    confirmed_until: z.iso.datetime().nullable().meta({
      description: 'Until when this session counts as confirmed; null when it does not',
    }),
    passkey: z.boolean().meta({ description: 'Whether a passkey can be used to confirm' }),
    password: z.boolean().meta({ description: 'Whether the password can be used to confirm' }),
    providers: z.array(confirmationProviderSchema).meta({
      description: 'The enabled providers the account is linked to, each of which can be used to confirm',
    }),
    recovery_email: z.boolean().meta({
      description: 'Whether a recovery link can be sent to the email address of this account now',
    }),
    wait_until: z.iso.datetime().nullable().meta({
      description: 'When the wait of this session ends and it counts as confirmed; null when none runs',
    }),
  })
  .meta({
    description: 'Until when this session counts as confirmed, and the ways the account has to confirm',
    id: 'ConfirmationResponse',
  })

export type ConfirmationResponse = z.infer<typeof confirmationResponseSchema>

export const confirmRequiredResponseSchema = z
  .object({
    code: z.literal(CONFIRM_REQUIRED_CODE),
    error: z.string().meta({ description: 'What went wrong, as a message to show' }),
    success: z.literal(false),
  })
  .meta({
    description: 'The answer (403) to a session that has to confirm who it is first',
    id: 'ConfirmRequiredResponse',
  })

export type ConfirmRequiredResponse = z.infer<typeof confirmRequiredResponseSchema>
