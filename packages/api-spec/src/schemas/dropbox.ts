import { z } from 'zod'

import { baseResponseSchema } from './common.ts'
import { providerSyncStatusSchema } from './sync.ts'

export const DROPBOX_DEFAULT_FOLDER = '/Apps/WahooFitness'

/** Trimmed, starting with `/`, and without a trailing slash except for the root itself. */
export const normalizeDropboxFolderPath = (path: string): string => {
  const trimmed = path.trim()
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, '') || '/' : trimmed
}

export const dropboxFolderPathSchema = z
  .string()
  .max(1024)
  .transform(normalizeDropboxFolderPath)
  .refine((path) => path.startsWith('/'), { message: 'A Dropbox folder path starts with /' })
  .meta({
    description:
      'The Dropbox folder whose activity files are imported, with its subfolders; starts with `/`, `/` for the whole Dropbox',
    example: DROPBOX_DEFAULT_FOLDER,
  })

export const setDropboxFolderBodySchema = z
  .object({ folder_path: dropboxFolderPathSchema })
  .meta({ description: 'The Dropbox folder to import activity files from', id: 'SetDropboxFolderBody' })

export type SetDropboxFolderBody = z.infer<typeof setDropboxFolderBodySchema>

export const dropboxFolderResponseSchema = baseResponseSchema
  .extend({
    account_email: z.string().optional().meta({
      description: 'The email of the connected Dropbox account, when Dropbox answered',
    }),
    connected: z.boolean().meta({ description: 'Whether a Dropbox account is connected' }),
    folder_path: z.string().meta({
      description: 'The Dropbox folder whose activity files are imported, with its subfolders',
      example: DROPBOX_DEFAULT_FOLDER,
    }),
  })
  .meta({ id: 'DropboxFolderResponse' })

export type DropboxFolderResponse = z.infer<typeof dropboxFolderResponseSchema>

export const dropboxSyncStartSchema = z.enum(['syncing', 'not_connected', 'already_syncing']).meta({
  description:
    'syncing: a pass over the folder started in the background; not_connected: no Dropbox account is connected; already_syncing: a pass is running already',
  id: 'DropboxSyncStart',
})

export type DropboxSyncStart = z.infer<typeof dropboxSyncStartSchema>

export const dropboxSyncResponseSchema = baseResponseSchema
  .extend({ status: dropboxSyncStartSchema.optional() })
  .meta({ id: 'DropboxSyncResponse' })

export type DropboxSyncResponse = z.infer<typeof dropboxSyncResponseSchema>

export const dropboxSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Dropbox sync states' }),
  })
  .meta({ id: 'DropboxSyncStatusResponse' })

export type DropboxSyncStatusResponse = z.infer<typeof dropboxSyncStatusResponseSchema>
