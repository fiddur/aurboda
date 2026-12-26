import {
  type BaseResponse,
  type LinkNextcloudContactsBody,
  linkNextcloudContactsBodySchema,
  type LinkNextcloudContactsResponse,
  type NextcloudCalendarsResponse,
  type NextcloudConnectionResponse,
  type NextcloudContactsResponse,
  type NextcloudDisconnectResponse,
  type NextcloudFilesFolderResponse,
  type NextcloudFoldersQuery,
  nextcloudFoldersQuerySchema,
  type NextcloudFoldersResponse,
  type NextcloudLoginPollResponse,
  type NextcloudLoginResponse,
  type SetNextcloudCalendarsBody,
  setNextcloudCalendarsBodySchema,
  type SetNextcloudFilesFolderBody,
  setNextcloudFilesFolderBodySchema,
  type StartNextcloudLoginBody,
  startNextcloudLoginBodySchema,
  UUID_RE,
} from '@aurboda/api-spec'

import type { NextcloudService } from '../services/nextcloud.ts'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { CONTACT_LINK_NOT_FOUND } from '../services/nextcloud-contacts.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

/** What the service refused, as an answer; anything else is an unexpected error and thrown on. */
const refusal = (error: unknown): { body: { error: string; success: false }; code: 400 | 502 } => {
  if (error instanceof NextcloudInputError) {
    return { body: { error: error.message, success: false }, code: 400 }
  }
  if (error instanceof NextcloudApiError) return { body: { error: error.message, success: false }, code: 502 }
  throw error
}

export const createNextcloudRouter = (
  authMiddleware: AnyMiddleware,
  nextcloud: Pick<
    NextcloudService,
    | 'disconnect'
    | 'getConnection'
    | 'getFilesFolder'
    | 'linkContacts'
    | 'listCalendars'
    | 'listContacts'
    | 'listFolders'
    | 'pollLogin'
    | 'setCalendars'
    | 'setFilesFolder'
    | 'startLogin'
    | 'unlinkContact'
  >,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, NextcloudConnectionResponse>('/', authMiddleware, async (req, res) => {
    res.json(await nextcloud.getConnection(req.user!))
  })

  router.delete<Record<string, never>, NextcloudDisconnectResponse>('/', authMiddleware, async (req, res) => {
    res.json(await nextcloud.disconnect(req.user!))
  })

  router.post<Record<string, never>, NextcloudLoginResponse | BaseResponse, StartNextcloudLoginBody>(
    '/login',
    authMiddleware,
    validateBody(startNextcloudLoginBodySchema),
    async (req, res) => {
      try {
        res.json(await nextcloud.startLogin(req.user!, req.body.server_url))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.post<Record<string, never>, NextcloudLoginPollResponse | BaseResponse>(
    '/login/poll',
    authMiddleware,
    async (req, res) => {
      try {
        res.json(await nextcloud.pollLogin(req.user!))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.get<Record<string, never>, NextcloudCalendarsResponse | BaseResponse>(
    '/calendars',
    authMiddleware,
    async (req, res) => {
      try {
        res.json(await nextcloud.listCalendars(req.user!))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.put<Record<string, never>, NextcloudCalendarsResponse | BaseResponse, SetNextcloudCalendarsBody>(
    '/calendars',
    authMiddleware,
    validateBody(setNextcloudCalendarsBodySchema),
    async (req, res) => {
      try {
        res.json(await nextcloud.setCalendars(req.user!, req.body.hrefs))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.get<Record<string, never>, NextcloudContactsResponse | BaseResponse>(
    '/contacts',
    authMiddleware,
    async (req, res) => {
      try {
        res.json(await nextcloud.listContacts(req.user!))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.post<Record<string, never>, LinkNextcloudContactsResponse | BaseResponse, LinkNextcloudContactsBody>(
    '/contacts/links',
    authMiddleware,
    validateBody(linkNextcloudContactsBodySchema),
    async (req, res) => {
      try {
        res.json(await nextcloud.linkContacts(req.user!, req.body))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.delete<{ person_id: string }, BaseResponse>(
    '/contacts/links/:person_id',
    authMiddleware,
    async (req, res) => {
      const { person_id } = req.params
      if (UUID_RE.test(person_id) && (await nextcloud.unlinkContact(req.user!, person_id))) {
        res.json({ success: true })
        return
      }
      res.status(404).json({ error: CONTACT_LINK_NOT_FOUND, success: false })
    },
  )

  router.get<Record<string, never>, NextcloudFilesFolderResponse>(
    '/files/folder',
    authMiddleware,
    async (req, res) => {
      res.json(await nextcloud.getFilesFolder(req.user!))
    },
  )

  router.put<Record<string, never>, NextcloudFilesFolderResponse | BaseResponse, SetNextcloudFilesFolderBody>(
    '/files/folder',
    authMiddleware,
    validateBody(setNextcloudFilesFolderBodySchema),
    async (req, res) => {
      try {
        res.json(await nextcloud.setFilesFolder(req.user!, req.body.folder_path))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.get<Record<string, never>, NextcloudFoldersResponse | BaseResponse, unknown, NextcloudFoldersQuery>(
    '/files/folders',
    authMiddleware,
    validateQuery(nextcloudFoldersQuerySchema),
    async (req, res) => {
      try {
        res.json(await nextcloud.listFolders(req.user!, req.query.path))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  return router
}
