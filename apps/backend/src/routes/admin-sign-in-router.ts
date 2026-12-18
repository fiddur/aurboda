import {
  type SignInSettingsResponse,
  type UpdateSignInSettingsBody,
  updateSignInSettingsBodySchema,
} from '@aurboda/api-spec'

import type { SignInSettingsAdmin } from '../services/sign-in-settings.ts'

import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

/** The admin's sign-in settings, mounted at `/admin/sign-in-settings`. */
export const createAdminSignInRouter = (
  authMiddleware: AnyMiddleware,
  adminMiddleware: AnyMiddleware,
  signInSettings: SignInSettingsAdmin,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, SignInSettingsResponse>(
    '/',
    authMiddleware,
    adminMiddleware,
    async (_req, res) => {
      res.json({ settings: await signInSettings.read(), success: true })
    },
  )

  router.patch<Record<string, never>, SignInSettingsResponse, UpdateSignInSettingsBody>(
    '/',
    authMiddleware,
    adminMiddleware,
    validateBody(updateSignInSettingsBodySchema),
    async (req, res) => {
      res.json({ settings: await signInSettings.update(req.user!, req.body), success: true })
    },
  )

  return router
}
