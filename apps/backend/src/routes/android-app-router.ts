import type { BaseResponse } from '@aurboda/api-spec'

import path from 'node:path'

import type { CarriedAndroidApp } from '../services/android-app.ts'

import { type TypedRouter, typedRouter } from '../typed-router.ts'

export const NO_ANDROID_APP_ERROR = 'This server carries no Android app'

export const createAndroidAppRouter = (carried: CarriedAndroidApp | null): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, BaseResponse>('/aurboda.apk', (_req, res, next) => {
    if (carried === null) {
      res.status(404).json({ error: NO_ANDROID_APP_ERROR, success: false })
      return
    }
    res.sendFile(
      path.basename(carried.file),
      {
        cacheControl: false,
        headers: {
          'Cache-Control': 'no-cache',
          'Content-Disposition': 'attachment; filename="aurboda.apk"',
          'Content-Type': 'application/vnd.android.package-archive',
        },
        root: path.dirname(carried.file),
      },
      (error) => {
        if (error && !res.headersSent) next(error)
      },
    )
  })

  return router
}
