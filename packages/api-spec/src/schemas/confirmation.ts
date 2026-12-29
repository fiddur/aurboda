import { z } from 'zod'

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
  })
  .meta({
    description: 'Until when this session counts as confirmed, and the ways the account has to confirm',
    id: 'ConfirmationResponse',
  })

export type ConfirmationResponse = z.infer<typeof confirmationResponseSchema>
