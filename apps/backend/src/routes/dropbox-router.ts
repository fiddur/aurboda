import {
  type DropboxFolderResponse,
  type SetDropboxFolderBody,
  setDropboxFolderBodySchema,
} from '@aurboda/api-spec'

import type { DropboxService } from '../services/dropbox.ts'

import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

export const createDropboxRouter = (
  authMiddleware: AnyMiddleware,
  dropbox: Pick<DropboxService, 'getFolder' | 'setFolder'>,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, DropboxFolderResponse>('/folder', authMiddleware, async (req, res) => {
    res.json(await dropbox.getFolder(req.user!))
  })

  router.put<Record<string, never>, DropboxFolderResponse, SetDropboxFolderBody>(
    '/folder',
    authMiddleware,
    validateBody(setDropboxFolderBodySchema),
    async (req, res) => {
      res.json(await dropbox.setFolder(req.user!, req.body.folder_path))
    },
  )

  return router
}
