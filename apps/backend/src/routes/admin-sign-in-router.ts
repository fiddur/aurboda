import {
  type BaseResponse,
  type SignInSettingsResponse,
  type UpdateSignInSettingsBody,
  updateSignInSettingsBodySchema,
} from '@aurboda/api-spec'

import type { SignInSettingsAdmin } from '../services/sign-in-settings.ts'

import { sessionOnly } from '../api/session-only.ts'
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

  router.patch<Record<string, never>, SignInSettingsResponse | BaseResponse, UpdateSignInSettingsBody>(
    '/',
    authMiddleware,
    adminMiddleware,
    sessionOnly,
    validateBody(updateSignInSettingsBodySchema),
    async (req, res) => {
      const result = await signInSettings.update(req.user!, req.body)
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ settings: result.settings, success: true })
    },
  )

  return router
}
