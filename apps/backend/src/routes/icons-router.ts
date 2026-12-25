import type { BaseResponse, UploadIconResponse } from '@aurboda/api-spec'
import type { RequestHandler } from 'express'

import { singleUpload } from '../api/upload.ts'
import { getIcon } from '../db/icons.ts'
import { isMissingDatabase } from '../db/pg-errors.ts'
import { isValidUsername } from '../services/account-signup.ts'
import { isAllowedContentType, isIconError, processAndStoreIcon, removeIcon } from '../services/icons.ts'
import { type TypedRouter, typedRouter } from '../typed-router.ts'
import { UUID_RE } from '../utils.ts'

const upload = singleUpload({ field: 'icon', fields: 2, fileSize: 10 * 1024 * 1024 })

/** Opened as a page, an SVG would otherwise run in the app's own origin. */
const ICON_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"

const findIcon = async (user: string, id: string) => {
  try {
    return await getIcon(user, id)
  } catch (error) {
    if (isMissingDatabase(error)) return undefined
    throw error
  }
}

export const createIconsRouter = (authMiddleware: RequestHandler): TypedRouter => {
  const router = typedRouter()

  router.get<{ user: string; id: string }, { error: string; success: boolean } | Buffer>(
    '/:user/:id',
    async (req, res) => {
      const { user, id } = req.params
      if (!isValidUsername(user)) {
        res.status(404).json({ error: 'Icon not found', success: false })
        return
      }

      if (!UUID_RE.test(id)) {
        res.status(400).json({ error: 'Invalid icon ID', success: false })
        return
      }

      const icon = await findIcon(user, id)
      if (!icon) {
        res.status(404).json({ error: 'Icon not found', success: false })
        return
      }

      res.set('Content-Type', icon.content_type)
      res.set('Cache-Control', 'public, max-age=31536000, immutable')
      res.set('Content-Security-Policy', ICON_CSP)
      res.set('X-Content-Type-Options', 'nosniff')
      res.send(icon.data)
    },
  )

  router.post<Record<string, never>, UploadIconResponse>('/', authMiddleware, upload, async (req, res) => {
    const user = req.user!
    const file = req.file
    if (!file) {
      res.status(400).json({ error: 'No file uploaded', success: false })
      return
    }

    if (!isAllowedContentType(file.mimetype)) {
      res.status(400).json({
        error: `Unsupported file type: ${file.mimetype}. Allowed: PNG, JPEG, WebP, GIF, SVG`,
        success: false,
      })
      return
    }

    let id: string
    try {
      id = await processAndStoreIcon(user, file.buffer, file.mimetype)
    } catch (err) {
      if (!isIconError(err)) throw err
      res.status(err.icon_refusal === 'too_large' ? 413 : 400).json({ error: err.message, success: false })
      return
    }
    const url = `/api/icons/${user}/${id}`
    res.status(201).json({ id, success: true, url })
  })

  router.delete<{ id: string }, BaseResponse>('/:id', authMiddleware, async (req, res) => {
    const user = req.user!
    const { id } = req.params
    if (!UUID_RE.test(id)) {
      res.status(400).json({ error: 'Invalid icon ID', success: false })
      return
    }

    const deleted = await removeIcon(user, id)
    if (!deleted) {
      res.status(404).json({ error: 'Icon not found', success: false })
      return
    }

    res.json({ success: true })
  })

  return router
}
