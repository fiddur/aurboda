import { z } from 'zod'

export const importFolderProviders = ['dropbox', 'nextcloud'] as const

export const importFolderProviderSchema = z.enum(importFolderProviders).meta({
  description: 'The connected account whose activity files are imported from a folder',
})

/** A superset of `SetDropboxFolderBody` and `SetNextcloudFilesFolderBody`; the provider's own schema checks the path. */
export const setImportFolderToolSchema = z
  .object({
    folder_path: z.string().nullable().meta({
      description:
        'The folder to import from, with its subfolders, such as /Sport/Rides; / for all files. null imports none (nextcloud only)',
    }),
    provider: importFolderProviderSchema,
  })
  .meta({ description: 'Input for choosing an import folder over MCP', id: 'SetImportFolderToolInput' })
