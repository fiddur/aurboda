import { describe, expect, test, vi } from 'vitest'

import type { NextcloudConnection } from '../db/index.ts'
import type { FolderListing } from '../integrations/dav/files.ts'

import { NextcloudApiError } from '../integrations/nextcloud/errors.ts'
import { createNextcloudFilesService, type NextcloudFilesDeps } from './nextcloud-files.ts'

const connection: NextcloudConnection = {
  app_password: 'made-up',
  login_name: 'alice',
  server_url: 'https://cloud.example.org',
  user_id: 'alice',
}

const entry = (path: string) => ({
  etag: 'e',
  is_folder: path.endsWith('/'),
  name: path.split('/').findLast((segment) => segment !== '') ?? '',
  path,
  size: undefined,
})

const setup = ({
  connected = true,
  folder = null as string | null,
  list = async (): Promise<FolderListing> => ({ entries: [], etag: 'e' }),
} = {}) => {
  const deps = {
    auditInfo: vi.fn(),
    auditWarn: vi.fn(),
    client: { downloadFile: vi.fn(async () => new Uint8Array()), listFolder: vi.fn(list) },
    deleteSeen: vi.fn(async () => {}),
    deleteSeenBelow: vi.fn(async () => {}),
    getConnection: async () => (connected ? connection : null),
    getFolder: async () => folder,
    imports: { complete: vi.fn(), importFile: vi.fn(), recordFailed: vi.fn(), start: vi.fn() },
    listSeen: async () => [],
    markSeen: vi.fn(async () => {}),
    now: () => new Date('2026-06-01T06:00:00Z'),
    setFolder: vi.fn(async () => {}),
    upsertSyncState: vi.fn(async () => {}),
  } satisfies NextcloudFilesDeps
  return { deps, service: createNextcloudFilesService(deps) }
}

const refusedWith = (status?: number) => async (): Promise<FolderListing> => {
  throw new NextcloudApiError('Nextcloud answered', status)
}

test('answers the chosen folder without asking Nextcloud', async () => {
  const { deps, service } = setup({ folder: '/Sport' })
  expect(await service.getFolder('alice')).toEqual({ folder_path: '/Sport', success: true })
  expect(deps.client.listFolder).not.toHaveBeenCalled()
})

describe('setFolder', () => {
  test('stores a folder that is there', async () => {
    const { deps, service } = setup()
    expect(await service.setFolder('alice', '/Sport')).toEqual({ folder_path: '/Sport', success: true })
    expect(deps.client.listFolder).toHaveBeenCalledWith(connection, '/Sport')
    expect(deps.setFolder).toHaveBeenCalledWith('alice', '/Sport')
  })

  test('takes none without asking Nextcloud', async () => {
    const { deps, service } = setup({ folder: '/Sport' })
    expect(await service.setFolder('alice', null)).toEqual({ folder_path: null, success: true })
    expect(deps.client.listFolder).not.toHaveBeenCalled()
    expect(deps.setFolder).toHaveBeenCalledWith('alice', null)
  })

  test.each([
    ['is not there', 404],
    ['is a file', 207],
  ])('refuses one that %s', async (_what, status) => {
    const { deps, service } = setup({ list: refusedWith(status) })
    await expect(service.setFolder('alice', '/x')).rejects.toMatchObject({
      message: 'No folder /x in your Nextcloud files',
      name: 'NextcloudInputError',
    })
    expect(deps.setFolder).not.toHaveBeenCalled()
  })

  test('stores nothing when Nextcloud cannot tell', async () => {
    const { deps, service } = setup({ list: refusedWith() })
    await expect(service.setFolder('alice', '/x')).rejects.toBeInstanceOf(NextcloudApiError)
    expect(deps.setFolder).not.toHaveBeenCalled()
  })
})

describe('listFolders', () => {
  test('answers the folders by name', async () => {
    const list = async () => ({
      entries: ['/S/b/', '/S/a.fit', '/S/År/', '/S/a/'].map(entry),
      etag: 'e',
    })
    const { service } = setup({ list })
    expect(await service.listFolders('alice', '/S')).toEqual({
      folders: [
        { name: 'a', path: '/S/a' },
        { name: 'År', path: '/S/År' },
        { name: 'b', path: '/S/b' },
      ],
      path: '/S',
      success: true,
    })
  })

  test('refuses one that is not there', async () => {
    const { service } = setup({ list: refusedWith(404) })
    await expect(service.listFolders('alice', '/x')).rejects.toThrow('No folder /x in your Nextcloud files')
  })
})

test('nothing is chosen or listed without a connection', async () => {
  const { deps, service } = setup({ connected: false })
  for (const attempt of [
    service.setFolder('alice', '/x'),
    service.setFolder('alice', null),
    service.listFolders('alice', '/'),
  ]) {
    await expect(attempt).rejects.toThrow('Nextcloud is not connected')
  }
  expect(deps.setFolder).not.toHaveBeenCalled()
})

test('clearFiles forgets the folder', async () => {
  const { deps, service } = setup({ folder: '/Sport' })
  await service.clearFiles('alice')
  expect(deps.setFolder).toHaveBeenCalledWith('alice', null)
})

test('syncFiles walks the chosen folder', async () => {
  const { deps, service } = setup({ folder: '/Sport' })
  expect(await service.syncFiles('alice')).toMatchObject({ folders_listed: 1 })
  expect(deps.client.listFolder).toHaveBeenCalledWith(connection, '/Sport/')
})
