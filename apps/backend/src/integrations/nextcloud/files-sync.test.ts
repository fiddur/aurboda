import { addHours, addMinutes, subHours } from 'date-fns'
import { describe, expect, test, vi } from 'vitest'

import type { NextcloudConnection, NextcloudFileSeen, SyncState } from '../../db/index.ts'
import type { ServerSideActivityFileImports } from '../../services/archive-imports/server-side.ts'
import type { FolderListing } from '../dav/files.ts'

import { MAX_ACTIVITY_FILE_BYTES } from '../../services/activity-files/parse.ts'
import { NextcloudApiError, oversizedAnswer } from './errors.ts'
import { type NextcloudFilesSyncDeps, syncNextcloudFiles } from './files-sync.ts'

const NOW = new Date('2026-06-01T06:00:00Z')

const connection: NextcloudConnection = {
  app_password: 'made-up',
  login_name: 'alice',
  server_url: 'https://cloud.example.org',
  user_id: 'alice',
}

/** Files by path with their ETag, and folders (ending with `/`) with theirs. */
type Tree = Record<string, string>

const listingOf = (tree: Tree, folder: string, sizes: Record<string, number>): FolderListing => {
  const etag = tree[folder]
  if (etag === undefined) throw new NextcloudApiError('Nextcloud answered 404', 404)
  const entries = Object.entries(tree)
    .filter(
      ([path]) => path !== folder && path.startsWith(folder) && /^[^/]+\/?$/.test(path.slice(folder.length)),
    )
    .map(([path, entryEtag]) => ({
      etag: entryEtag,
      is_folder: path.endsWith('/'),
      name: path.slice(folder.length).replace('/', ''),
      path,
      size: path.endsWith('/') ? undefined : (sizes[path] ?? 100),
    }))
  return { entries, etag }
}

const setup = ({
  chosen = '/S' as string | null,
  connected = true,
  downloadErrors = {} as Record<string, Error>,
  importFile = (async () => ({
    ok: true,
    outcome: 'imported',
  })) as ServerSideActivityFileImports['importFile'],
  listErrors = {} as Record<string, Error>,
  seen = [] as NextcloudFileSeen[],
  sizes = {} as Record<string, number>,
  tree = {} as Tree,
} = {}) => {
  const world = { chosen, connected, now: NOW, tree }
  const store = new Map(seen.map((row) => [row.path, row]))
  const states: SyncState[] = []
  const order: string[] = []
  const imports = {
    complete: vi.fn(async () => {}),
    importFile: vi.fn(importFile),
    recordFailed: vi.fn(async (_user: string, _run: string, _key: string, _message: string) => {}),
    start: vi.fn(async () => 'run-1'),
  } satisfies ServerSideActivityFileImports
  const deps = {
    auditInfo: vi.fn(),
    auditWarn: vi.fn(),
    deleteSeen: async (_user, paths) => paths.forEach((path) => store.delete(path)),
    deleteSeenBelow: async (_user, folder) =>
      [...store.keys()].filter((path) => path.startsWith(folder)).forEach((path) => store.delete(path)),
    downloadFile: vi.fn(async (_connection: NextcloudConnection, path: string, _maxBytes: number) => {
      order.push(`get ${path}`)
      const error = downloadErrors[path]
      if (error) throw error
      return new TextEncoder().encode(path)
    }),
    getConnection: async () => (world.connected ? connection : null),
    getFolder: async () => world.chosen,
    imports,
    listFolder: vi.fn(async (_connection: NextcloudConnection, path: string) => {
      order.push(`list ${path}`)
      const error = listErrors[path]
      if (error) throw error
      return listingOf(world.tree, path, sizes)
    }),
    listSeen: async () => [...store.values()],
    markSeen: async (_user, row) => {
      order.push(`mark ${row.path}`)
      store.set(row.path, row)
    },
    now: () => world.now,
    upsertSyncState: async (_user, state) => void states.push(state),
  } satisfies NextcloudFilesSyncDeps
  return {
    deps,
    downloaded: () => deps.downloadFile.mock.calls.map(([, path]) => path),
    imports,
    listed: () => deps.listFolder.mock.calls.map(([, path]) => path),
    order,
    seenPaths: () => [...store.keys()].toSorted(),
    states,
    store,
    sync: () => syncNextcloudFiles('alice', deps),
    world,
  }
}

const row = (path: string, etag: string, seen_at = subHours(NOW, 1)): NextcloudFileSeen => ({
  etag,
  path,
  seen_at,
})

const idle = { data_type: 'files', last_sync_time: NOW, provider: 'nextcloud', status: 'idle' }

describe('what a pass reads', () => {
  test('nothing without a connection', async () => {
    const { listed, states, sync } = setup({ connected: false })
    expect(await sync()).toEqual({ files_failed: 0, files_found: 0, files_imported: 0, folders_listed: 0 })
    expect(listed()).toEqual([])
    expect(states).toEqual([])
  })

  test('nothing without a folder, and is idle', async () => {
    const { listed, states, sync } = setup({ chosen: null })
    await sync()
    expect(listed()).toEqual([])
    expect(states).toEqual([idle])
  })

  test('imports the activity files of the folder and those below, and nothing else', async () => {
    const { deps, imports, states, sync } = setup({
      tree: {
        '/S/': 's1',
        '/S/R/': 'r1',
        '/S/R/b.gpx.gz': 'b1',
        '/S/a.fit': 'a1',
        '/S/all.zip': 'z1',
        '/S/notes.txt': 'n1',
      },
    })
    expect(await sync()).toEqual({ files_failed: 0, files_found: 2, files_imported: 2, folders_listed: 2 })
    expect(imports.start).toHaveBeenCalledExactlyOnceWith('alice', 'nextcloud')
    expect(imports.importFile.mock.calls.map(([, run, path]) => [run, path])).toEqual([
      ['run-1', '/S/a.fit'],
      ['run-1', '/S/R/b.gpx.gz'],
    ])
    expect(deps.downloadFile).toHaveBeenCalledWith(connection, '/S/a.fit', 100)
    expect(imports.complete).toHaveBeenCalledExactlyOnceWith('alice', 'run-1')
    expect(states[0]).toMatchObject({ status: 'syncing' })
    expect(states.at(-1)).toEqual(idle)
    expect(deps.auditInfo).toHaveBeenCalledTimes(1)
  })

  test('all files when that is what was chosen', async () => {
    const { downloaded, sync } = setup({ chosen: '/', tree: { '/': 'h1', '/a.fit': 'a1' } })
    await sync()
    expect(downloaded()).toEqual(['/a.fit'])
  })

  test('marks a folder only after all below it, with the ETag of its own listing', async () => {
    const { deps, order, store, sync, world } = setup({
      tree: { '/S/': 's1', '/S/R/': 'r1', '/S/R/b.fit': 'b1', '/S/a.fit': 'a1' },
    })
    const read = world.tree
    deps.downloadFile.mockImplementation(async (_connection, path) => {
      order.push(`get ${path}`)
      world.tree = { ...read, '/S/': 's2', '/S/R/': 'r2' }
      return new Uint8Array()
    })
    await sync()
    expect(order).toEqual([
      'list /S/',
      'get /S/a.fit',
      'mark /S/a.fit',
      'list /S/R/',
      'get /S/R/b.fit',
      'mark /S/R/b.fit',
      'mark /S/R/',
      'mark /S/',
    ])
    expect(store.get('/S/')?.etag).toBe('s1')
    expect(store.get('/S/R/')?.etag).toBe('r2')
  })
})

describe('what a later pass reads', () => {
  const tree = { '/S/': 's1', '/S/R/': 'r1', '/S/R/b.fit': 'b1', '/S/a.fit': 'a1' }

  test('neither an unchanged file nor an unchanged subfolder', async () => {
    const { deps, downloaded, imports, listed, sync } = setup({ tree })
    await sync()
    deps.listFolder.mockClear()
    deps.downloadFile.mockClear()
    expect(await sync()).toEqual({ files_failed: 0, files_found: 0, files_imported: 0, folders_listed: 1 })
    expect(listed()).toEqual(['/S/'])
    expect(downloaded()).toEqual([])
    expect(imports.start).toHaveBeenCalledTimes(1)
  })

  test('a file whose ETag changed', async () => {
    const { downloaded, store, sync } = setup({
      seen: [row('/S/a.fit', 'a0'), row('/S/R/b.fit', 'b1'), row('/S/R/', 'r0')],
      tree,
    })
    await sync()
    expect(downloaded()).toEqual(['/S/a.fit'])
    expect(store.get('/S/a.fit')?.etag).toBe('a1')
    expect(store.get('/S/R/')?.etag).toBe('r1')
  })

  test('a subfolder listed more than 24 hours ago, without its unchanged files', async () => {
    const { deps, downloaded, listed, sync, world } = setup({ tree })
    await sync()
    deps.listFolder.mockClear()
    deps.downloadFile.mockClear()
    world.now = addHours(NOW, 25)
    await sync()
    expect(listed()).toEqual(['/S/', '/S/R/'])
    expect(downloaded()).toEqual([])
  })

  test('a folder above does not count as read later than what was skipped below it', async () => {
    const { deps, listed, sync, world } = setup({
      tree: { '/S/': 's1', '/S/R/': 'r1', '/S/R/Q/': 'q1', '/S/R/Q/b.fit': 'b1' },
    })
    await sync()
    world.now = addHours(NOW, 23)
    world.tree = { ...world.tree, '/S/': 's2', '/S/R/': 'r2' }
    await sync()
    deps.listFolder.mockClear()
    world.now = addHours(NOW, 25)
    await sync()
    expect(listed()).toEqual(['/S/', '/S/R/', '/S/R/Q/'])
  })

  test('forgets files and folders that are gone, and keeps the rest', async () => {
    const { downloaded, seenPaths, sync } = setup({
      seen: [
        row('/S/a.fit', 'a1'),
        row('/S/R/b.fit', 'b1'),
        ...['/S/old.fit', '/S/Gone/deep/x.fit', '/S/Gone/y.fit'].map((path) => row(path, 'x')),
        row('/S/R/', 'r1'),
      ],
      tree,
    })
    await sync()
    expect(seenPaths()).toEqual(['/S/', '/S/R/', '/S/R/b.fit', '/S/a.fit'])
    expect(downloaded()).toEqual([])
  })
})

describe('a file', () => {
  const tree = { '/S/': 's1', '/S/a.fit': 'a1', '/S/b.fit': 'b1' }

  test('too large is reported once and not downloaded', async () => {
    const { deps, downloaded, seenPaths, sync } = setup({
      sizes: { '/S/a.fit': MAX_ACTIVITY_FILE_BYTES + 1 },
      tree,
    })
    expect(await sync()).toMatchObject({ files_failed: 0, files_found: 1 })
    await sync()
    expect(downloaded()).toEqual(['/S/b.fit'])
    expect(deps.auditWarn).toHaveBeenCalledTimes(1)
    expect(seenPaths()).toEqual(['/S/', '/S/a.fit', '/S/b.fit'])
  })

  test.each([
    ['duplicate', { files_failed: 0, files_imported: 0 }],
    ['failed', { files_failed: 2, files_imported: 0 }],
  ] as const)('that ends as %s is not tried again', async (outcome, counts) => {
    const { downloaded, sync } = setup({ importFile: async () => ({ ok: true, outcome }), tree })
    expect(await sync()).toMatchObject({ ...counts, files_found: 2 })
    await sync()
    expect(downloaded()).toEqual(['/S/a.fit', '/S/b.fit'])
  })

  test.each([
    ['403', new NextcloudApiError('Nextcloud answered 403', 403)],
    ['404', new NextcloudApiError('Nextcloud answered 404', 404)],
    ['more than listed', oversizedAnswer()],
  ])('whose download fails with %s is recorded and not tried again', async (_what, error) => {
    const { imports, seenPaths, states, sync } = setup({ downloadErrors: { '/S/a.fit': error }, tree })
    expect(await sync()).toMatchObject({ files_failed: 1, files_found: 2, files_imported: 1 })
    expect(imports.recordFailed).toHaveBeenCalledExactlyOnceWith(
      'alice',
      'run-1',
      'nextcloud:/S/a.fit',
      `/S/a.fit: ${error.message}`,
    )
    expect(seenPaths()).toEqual(['/S/', '/S/a.fit', '/S/b.fit'])
    expect(states.at(-1)).toEqual(idle)
  })

  test('that is locked is left for the next pass with its folders, and the pass goes on', async () => {
    const locked = { '/S/R/a.fit': new NextcloudApiError('Nextcloud answered 423', 423) }
    const { deps, imports, listed, seenPaths, states, sync } = setup({
      downloadErrors: locked,
      tree: { '/S/': 's1', '/S/R/': 'r1', '/S/R/a.fit': 'a1', '/S/R/b.fit': 'b1' },
    })
    expect(await sync()).toMatchObject({ files_failed: 0, files_imported: 1 })
    expect(imports.recordFailed).not.toHaveBeenCalled()
    expect(seenPaths()).toEqual(['/S/R/b.fit'])
    expect(states.at(-1)).toEqual(idle)
    expect(imports.start).toHaveBeenCalledTimes(1)

    deps.downloadFile.mockImplementation(async () => new Uint8Array())
    deps.listFolder.mockClear()
    expect(await sync()).toMatchObject({ files_imported: 1 })
    expect(listed()).toEqual(['/S/', '/S/R/'])
    expect(seenPaths()).toEqual(['/S/', '/S/R/', '/S/R/a.fit', '/S/R/b.fit'])
  })
})

describe('what Nextcloud does not answer', () => {
  const unanswered = [
    ['503', new NextcloudApiError('Nextcloud answered 503 for the file', 503)],
    ['a network error', new NextcloudApiError('Could not reach Nextcloud (ETIMEDOUT)')],
  ] as const

  test.each(unanswered)('%s of a download: the file waits and the pass goes on', async (_what, error) => {
    const { deps, imports, seenPaths, states, sync } = setup({
      downloadErrors: { '/S/a.fit': error },
      tree: { '/S/': 's1', '/S/a.fit': 'a1', '/S/b.fit': 'b1' },
    })
    expect(await sync()).toMatchObject({ files_failed: 0, files_found: 1, files_imported: 1 })
    expect(seenPaths()).toEqual(['/S/b.fit'])
    expect(states.at(-1)).toEqual({
      data_type: 'files',
      error_message: `Left for the next sync: /S/a.fit: ${error.message}`,
      last_sync_time: NOW,
      provider: 'nextcloud',
      status: 'error',
    })
    expect(imports.recordFailed).not.toHaveBeenCalled()
    expect(imports.complete).toHaveBeenCalledExactlyOnceWith('alice', 'run-1')

    deps.downloadFile.mockClear()
    deps.downloadFile.mockImplementation(async () => new Uint8Array())
    await sync()
    expect(deps.downloadFile.mock.calls.map(([, path]) => path)).toEqual(['/S/a.fit'])
    expect(states.at(-1)).toEqual(idle)
  })

  test.each([['403', new NextcloudApiError('Nextcloud answered 403', 403)] as const, ...unanswered])(
    '%s of a subfolder listing: it waits with the folders above it',
    async (_what, error) => {
      const { downloaded, seenPaths, states, sync } = setup({
        listErrors: { '/S/Q/': error },
        tree: { '/S/': 's1', '/S/Q/': 'q1', '/S/Q/a.fit': 'a1', '/S/R/': 'r1', '/S/R/b.fit': 'b1' },
      })
      await sync()
      expect(downloaded()).toEqual(['/S/R/b.fit'])
      expect(seenPaths()).toEqual(['/S/R/', '/S/R/b.fit'])
      expect(states.at(-1)).toMatchObject({
        error_message: `Left for the next sync: /S/Q/: ${error.message}`,
        status: 'error',
      })
    },
  )

  test('tells how many more were left', async () => {
    const down = new NextcloudApiError('Nextcloud answered 503 for the file', 503)
    const { states, sync } = setup({
      downloadErrors: { '/S/a.fit': down, '/S/c.fit': down },
      tree: { '/S/': 's1', '/S/a.fit': 'a1', '/S/b.fit': 'b1', '/S/c.fit': 'c1' },
    })
    await sync()
    expect(states.at(-1)?.error_message).toBe(
      'Left for the next sync: /S/a.fit: Nextcloud answered 503 for the file (and 1 more)',
    )
  })

  const fourFiles = { '/S/': 's1', '/S/a.fit': 'a1', '/S/b.fit': 'b1', '/S/c.fit': 'c1', '/S/d.fit': 'd1' }

  test('three times in a row, and a folder listing that is not answered either, ends the pass', async () => {
    const down = new NextcloudApiError('Could not reach Nextcloud (ECONNREFUSED)')
    const { deps, downloaded, imports, listed, states, sync } = setup({
      downloadErrors: { '/S/a.fit': down, '/S/b.fit': down, '/S/c.fit': down, '/S/d.fit': down },
      tree: fourFiles,
    })
    deps.listFolder.mockImplementationOnce(async () => listingOf(fourFiles, '/S/', {}))
    deps.listFolder.mockImplementationOnce(async () => {
      throw down
    })
    await sync()
    expect(downloaded()).toEqual(['/S/a.fit', '/S/b.fit', '/S/c.fit'])
    expect(listed()).toEqual(['/S/', '/S/'])
    expect(states.at(-1)).toMatchObject({
      error_message: `Nextcloud stopped answering at /S/c.fit: ${down.message}`,
      status: 'error',
    })
    expect(imports.start).not.toHaveBeenCalled()
  })

  test('three times in a row while the folder still lists: the pass goes on, this time and the next', async () => {
    const broken = new NextcloudApiError('Nextcloud answered 500 for the file', 500)
    const { deps, downloaded, listed, seenPaths, states, sync } = setup({
      downloadErrors: { '/S/a.fit': broken, '/S/b.fit': broken, '/S/c.fit': broken },
      tree: { ...fourFiles, '/S/R/': 'r1', '/S/R/e.fit': 'e1' },
    })
    expect(await sync()).toMatchObject({ files_imported: 2, folders_listed: 2 })
    expect(listed()).toEqual(['/S/', '/S/', '/S/R/'])
    expect(seenPaths()).toEqual(['/S/R/', '/S/R/e.fit', '/S/d.fit'])
    expect(states.at(-1)?.error_message).toBe(
      'Left for the next sync: /S/a.fit: Nextcloud answered 500 for the file (and 2 more)',
    )

    deps.downloadFile.mockClear()
    deps.listFolder.mockClear()
    await sync()
    expect(downloaded()).toEqual(['/S/a.fit', '/S/b.fit', '/S/c.fit'])
    expect(listed()).toEqual(['/S/', '/S/'])
    expect(states.at(-1)?.status).toBe('error')
  })

  test('ten such rows in one pass and the rest waits for the next', async () => {
    const broken = new NextcloudApiError('Nextcloud answered 500 for the file', 500)
    const names = Array.from({ length: 40 }, (_, index) => `/S/${String(index).padStart(2, '0')}.fit`)
    const { deps, downloaded, listed, seenPaths, states, sync } = setup({
      downloadErrors: Object.fromEntries(names.map((path) => [path, broken])),
      tree: { '/S/': 's1', ...Object.fromEntries(names.map((path) => [path, 'f1'])), '/S/R/': 'r1' },
    })
    await sync()
    expect(downloaded()).toEqual(names.slice(0, 30))
    expect(listed()).toEqual(Array.from({ length: 11 }, () => '/S/'))
    expect(seenPaths()).toEqual([])
    expect(states.at(-1)).toMatchObject({
      error_message: 'Left for the next sync: /S/00.fit: Nextcloud answered 500 for the file (and 29 more)',
      last_sync_time: NOW,
      status: 'error',
    })
    expect(states.filter(({ status }) => status === 'syncing')).toHaveLength(2 + 9)
    expect(deps.auditInfo).toHaveBeenCalledExactlyOnceWith(
      'alice',
      'sync',
      'Nextcloud left too much unanswered in one sync; the next sync goes on with the rest',
      expect.anything(),
    )
  })

  test('a refused sign-in on that listing ends the pass as one', async () => {
    const broken = new NextcloudApiError('Nextcloud answered 502 for the file', 502)
    const refused = new NextcloudApiError('Nextcloud refused the sign-in (401)', 401)
    const { deps, states, sync } = setup({
      downloadErrors: { '/S/a.fit': broken, '/S/b.fit': broken, '/S/c.fit': broken },
      tree: fourFiles,
    })
    deps.listFolder.mockImplementationOnce(async () => listingOf(fourFiles, '/S/', {}))
    deps.listFolder.mockImplementationOnce(async () => {
      throw refused
    })
    await sync()
    expect(states.at(-1)).toMatchObject({ auth_failed_at: NOW, error_message: refused.message })
  })

  test('subfolders that are not answered are counted the same, and their parent is what is listed', async () => {
    const down = new NextcloudApiError('Nextcloud answered 503', 503)
    const { listed, states, sync } = setup({
      listErrors: { '/S/A/': down, '/S/B/': down, '/S/C/': down },
      tree: { '/S/': 's1', '/S/A/': 'a1', '/S/B/': 'b1', '/S/C/': 'c1', '/S/D/': 'd1', '/S/D/d.fit': 'f1' },
    })
    expect(await sync()).toMatchObject({ files_imported: 1 })
    expect(listed()).toEqual(['/S/', '/S/A/', '/S/B/', '/S/C/', '/S/', '/S/D/'])
    expect(states.at(-1)?.error_message).toBe(
      'Left for the next sync: /S/A/: Nextcloud answered 503 (and 2 more)',
    )
  })

  test('an answer in between starts the count again', async () => {
    const down = new NextcloudApiError('Could not reach Nextcloud (ECONNRESET)')
    const { downloaded, sync } = setup({
      downloadErrors: { '/S/a.fit': down, '/S/b.fit': down, '/S/d.fit': down, '/S/e.fit': down },
      tree: {
        '/S/': 's1',
        '/S/a.fit': 'a1',
        '/S/b.fit': 'b1',
        '/S/c.fit': 'c1',
        '/S/d.fit': 'd1',
        '/S/e.fit': 'e1',
        '/S/f.fit': 'f1',
      },
    })
    expect(await sync()).toMatchObject({ files_imported: 2 })
    expect(downloaded()).toHaveLength(6)
  })
})

describe('what ends a pass', () => {
  const tree = { '/S/': 's1', '/S/a.fit': 'a1', '/S/b.fit': 'b1' }

  test('a 429 of a download: nothing more is asked and the next goes on from there', async () => {
    const error = new NextcloudApiError('Nextcloud answered 429 for the file', 429)
    const { deps, imports, seenPaths, states, sync } = setup({ downloadErrors: { '/S/a.fit': error }, tree })
    expect(await sync()).toMatchObject({ files_failed: 0, files_imported: 0 })
    expect(seenPaths()).toEqual([])
    expect(states.at(-1)).toEqual({
      auth_failed_at: undefined,
      data_type: 'files',
      error_message: error.message,
      provider: 'nextcloud',
      status: 'error',
    })
    expect(imports.recordFailed).not.toHaveBeenCalled()
    expect(deps.downloadFile).toHaveBeenCalledTimes(1)
  })

  test.each(['downloadErrors', 'listErrors'])('a refused sign-in (%s)', async (where) => {
    const refused = new NextcloudApiError('Nextcloud refused the sign-in (401): sign in again', 401)
    const { seenPaths, states, sync } = setup({ [where]: { '/S/': refused, '/S/a.fit': refused }, tree })
    await sync()
    expect(states.at(-1)).toMatchObject({ auth_failed_at: NOW, status: 'error' })
    expect(seenPaths()).toEqual([])
  })

  test('a chosen folder that is gone', async () => {
    const { states, sync } = setup({ chosen: '/Old', tree })
    await sync()
    expect(states.at(-1)).toMatchObject({
      error_message: 'Folder /Old not found in Nextcloud',
      status: 'error',
    })
  })

  test('another listing error', async () => {
    const { deps, states, sync } = setup({
      listErrors: { '/S/': new NextcloudApiError('Nextcloud answered 500', 500) },
      tree,
    })
    await sync()
    expect(states.at(-1)).toMatchObject({ error_message: 'Nextcloud answered 500', status: 'error' })
    expect(deps.auditWarn).toHaveBeenCalledTimes(1)
  })

  test('an import run that was closed', async () => {
    const { downloaded, seenPaths, states, sync } = setup({
      importFile: async () => ({ error: 'No longer open', ok: false, runClosed: true }),
      tree,
    })
    await sync()
    expect(downloaded()).toEqual(['/S/a.fit'])
    expect(seenPaths()).toEqual([])
    expect(states.at(-1)?.status).toBe('error')
  })
})

describe('a pass goes on', () => {
  test('past a subfolder that is gone since it was listed, whose parent is not marked', async () => {
    const { seenPaths, states, sync } = setup({
      listErrors: { '/S/A/': new NextcloudApiError('Nextcloud answered 404', 404) },
      tree: { '/S/': 's1', '/S/A/': 'x1', '/S/B/': 'b1', '/S/B/b.fit': 'f1' },
    })
    expect(await sync()).toMatchObject({ files_imported: 1, folders_listed: 2 })
    expect(seenPaths()).toEqual(['/S/B/', '/S/B/b.fit'])
    expect(states.at(-1)).toEqual(idle)
  })

  test('no deeper than 32 levels', async () => {
    const levels = Array.from({ length: 34 }, (_, level) => `/S/${'d/'.repeat(level)}`)
    const { deps, listed, seenPaths, states, sync } = setup({
      tree: { ...Object.fromEntries(levels.map((path) => [path, 'e'])), '/S/a.fit': 'a1' },
    })
    await sync()
    expect(listed()).toEqual(levels.slice(0, 33))
    expect(seenPaths()).toEqual(['/S/a.fit'])
    expect(states.at(-1)).toEqual(idle)
    const tooDeep = 'Nextcloud folders too many levels below the chosen one are not read'
    expect(deps.auditInfo.mock.calls.filter(([, , message]) => message === tooDeep)).toEqual([
      ['alice', 'sync', tooDeep, { levels: 32, path: levels[33] }],
    ])
  })

  test('to 2,000 folders, and the next pass to the others', async () => {
    const names = Array.from({ length: 2500 }, (_, index) => `/S/${String(index).padStart(4, '0')}/`)
    const { deps, listed, states, store, sync } = setup({
      tree: { '/S/': 's1', ...Object.fromEntries(names.map((path) => [path, 'e'])) },
    })
    deps.listFolder.mockImplementation(async (_connection, path) =>
      path === '/S/'
        ? {
            entries: names.map((name) => ({
              etag: 'e',
              is_folder: true,
              name: name.slice(3, -1),
              path: name,
              size: undefined,
            })),
            etag: 's1',
          }
        : { entries: [], etag: 'e' },
    )
    expect(await sync()).toMatchObject({ folders_listed: 2000 })
    expect(states.at(-1)).toEqual(idle)
    expect(store.has('/S/')).toBe(false)
    deps.listFolder.mockClear()
    await sync()
    expect(listed()).toEqual(['/S/', ...names.slice(1999)])
    expect(store.has('/S/')).toBe(true)
  })

  test('until the folder is changed, or the account disconnected', async () => {
    for (const change of [{ chosen: '/Other' }, { chosen: null }, { connected: false }]) {
      const { deps, listed, states, store, sync, world } = setup({
        tree: { '/S/': 's1', '/S/R/': 'r1', '/S/a.fit': 'a1' },
      })
      deps.downloadFile.mockImplementation(async () => {
        Object.assign(world, change)
        return new Uint8Array()
      })
      await sync()
      expect(listed()).toEqual(['/S/'])
      expect(store.has('/S/')).toBe(false)
      expect(states.at(-1)).toEqual(idle)
    }
  })
})

test('says it is still syncing at each folder and every 10 files', async () => {
  const files = Array.from({ length: 25 }, (_, index) => [`/S/${index}.fit`, 'e'])
  const { states, sync } = setup({ tree: { '/S/': 's1', '/S/R/': 'r1', ...Object.fromEntries(files) } })
  await sync()
  expect(states.filter(({ status }) => status === 'syncing')).toHaveLength(1 + 2 + 2)
})

test('remembers a folder as of when it was listed', async () => {
  const { deps, store, sync, world } = setup({ tree: { '/S/': 's1', '/S/a.fit': 'a1' } })
  deps.downloadFile.mockImplementation(async () => {
    world.now = addMinutes(NOW, 5)
    return new Uint8Array()
  })
  await sync()
  expect(store.get('/S/')?.seen_at).toEqual(NOW)
  expect(store.get('/S/a.fit')?.seen_at).toEqual(addMinutes(NOW, 5))
})
