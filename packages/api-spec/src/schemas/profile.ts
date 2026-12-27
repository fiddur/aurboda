import { z } from 'zod'

import { baseResponseSchema } from './common.ts'

export const DISPLAY_NAME_MAX_LENGTH = 100
export const EMAIL_MAX_LENGTH = 254

/** C0/C1 controls (tab and newline included), bidi embeddings and overrides, and bidi isolates. */
const CONTROL_OR_BIDI_CHARACTERS = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u

export const hasControlOrBidiCharacters = (value: string): boolean => CONTROL_OR_BIDI_CHARACTERS.test(value)

/** Trimmed; an empty string means none, as null does. */
export const displayNameInputSchema = z
  .string()
  .trim()
  .max(DISPLAY_NAME_MAX_LENGTH, `Display name must be at most ${DISPLAY_NAME_MAX_LENGTH} characters`)
  .refine((value) => !hasControlOrBidiCharacters(value), {
    message: 'Display name must not contain control or bidirectional formatting characters',
  })
  .meta({
    description:
      'Name shown on your profile and posts, in the feed and to followers on other servers (at most 100 characters, no control or bidirectional formatting characters; empty for none)',
    example: 'Fredrik Liljegren',
  })

export const emailFormatSchema = z.email()

/** Trimmed, case kept as typed; an empty string means none, as null does. */
export const emailInputSchema = z
  .string()
  .trim()
  .max(EMAIL_MAX_LENGTH, `Email must be at most ${EMAIL_MAX_LENGTH} characters`)
  .refine((value) => value === '' || emailFormatSchema.safeParse(value).success, {
    message: 'Not a valid email address',
  })
  .meta({
    description:
      'Email address, private: only you and the server admins see it, it is never public or federated (empty for none)',
    example: 'me@example.com',
  })

/** A trimmed optional text field as stored: an empty string clears it, as null does. */
export const blankToNull = <T extends string | null | undefined>(value: T): T | null =>
  typeof value === 'string' && value.trim() === '' ? null : value

export const accountEmailResponseSchema = baseResponseSchema
  .extend({
    email: z.string().nullable().meta({
      description: 'Your email address; null when none is set. Only you and the server admins see it.',
    }),
    email_enabled: z.boolean().meta({
      description:
        'Whether this server sends email. When false, nothing is sent and the address stays unverified.',
    }),
    recovery_available_at: z.string().nullable().meta({
      description:
        'ISO timestamp from which the account can be recovered by email: replacing or clearing a verified address holds recovery for three days. Null when there is no hold or it has lapsed.',
    }),
    verified: z.boolean().meta({
      description:
        'Whether the address was confirmed by its emailed link. Only a verified address gets account mail (password reset and recovery links); changing the address clears it.',
    }),
  })
  .meta({
    description: "The authenticated user's private email address and whether it is verified",
    id: 'AccountEmailResponse',
  })

export type AccountEmailResponse = z.infer<typeof accountEmailResponseSchema>

export const updateAccountEmailBodySchema = z
  .object({
    email: emailInputSchema.nullable(),
  })
  .meta({
    description:
      'Set or clear your email address (null or an empty string clears it). It is private: only you and the server admins see it. A new address is unverified: when the server sends email, a verification link goes to it, and only a verified address is used for password reset and account recovery.',
    id: 'UpdateAccountEmailBody',
  })

export type UpdateAccountEmailBody = z.infer<typeof updateAccountEmailBodySchema>

export const emailVerificationStatusSchema = z.enum(['sent', 'already_verified']).meta({
  description: '`sent`: a new verification link is on its way; `already_verified`: nothing was sent',
  id: 'EmailVerificationStatus',
})

export type EmailVerificationStatus = z.infer<typeof emailVerificationStatusSchema>

export const sendEmailVerificationResponseSchema = baseResponseSchema
  .extend({ status: emailVerificationStatusSchema })
  .meta({
    description: 'The outcome of asking for a new verification link',
    id: 'SendEmailVerificationResponse',
  })

export type SendEmailVerificationResponse = z.infer<typeof sendEmailVerificationResponseSchema>

/** An invitation is about 150 characters. The limit matters: one given without a login is kept until the signup ends. */
export const invitationTokenSchema = z.string().max(512).meta({
  description: 'Invitation token (required in invite_only mode)',
})

/** The optional profile fields a signup may carry. */
export const signupProfileShape = {
  display_name: displayNameInputSchema.optional(),
  email: emailInputSchema.optional(),
}

export const signupProfileSchema = z.object(signupProfileShape)

export type SignupProfile = z.infer<typeof signupProfileSchema>

export const profileAvatarResponseSchema = baseResponseSchema
  .extend({ url: z.string().optional().meta({ description: 'Absolute URL of the new profile picture' }) })
  .meta({ description: 'The uploaded profile picture', id: 'ProfileAvatarResponse' })

export type ProfileAvatarResponse = z.infer<typeof profileAvatarResponseSchema>
