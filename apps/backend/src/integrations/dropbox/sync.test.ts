import { describe, expect, test, vi } from 'vitest'

import type { SyncState } from '../../db/index.ts'
import type { ServerSideActivityFileImports } from '../../services/archive-imports/server-side.ts'
import type { DropboxEntry, DropboxListPage } from './client.ts'

import { MAX_ACTIVITY_FILE_BYTES } from '../../services/activity-files/parse.ts'
import { type DropboxSyncDeps, importableFiles, syncDropboxFolder } from './sync.ts'

const NOW = new Date('2026-06-01T12:00:00Z')

const file = (name: string, size = 100): DropboxEntry => ({
  '.tag': 'file',
  id: `id:${name}`,
  name,
  path_display: `/Apps/WahooFitness/${name}`,
  path_lower: `/apps/wahoofitness/${name.toLowerCase()}`,
  size,
})

const page = (entries: DropboxEntry[], cursor: string, has_more = false): DropboxListPage => ({
  cursor,
  entries,
  has_more,
})

const apiError = (status: number, summary: string) =>
  Object.assign(new Error(`Dropbox API ${status}`), { name: 'DropboxApiError', status, summary })

const setup = ({
  connected = true,
  cursor = null as string | null,
  list = async (): Promise<DropboxListPage> => page([], 'c1'),
  pages = [] as (DropboxListPage | Error)[],
  download = async (_token: string, path: string, _maxBytes: number) => new TextEncoder().encode(path),
  importFile = (async () => ({
    ok: true,
    outcome: 'imported',
  })) as ServerSideActivityFileImports['importFile'],
} = {}) => {
  const order: string[] = []
  const states: SyncState[] = []
  const continued = [...pages]
  const imports: ServerSideActivityFileImports = {
    complete: vi.fn(async () => {
      order.push('complete')
    }),
    importFile: vi.fn(async (user, runId, path, bytes) => {
      order.push(`import ${path}`)
      return importFile(user, runId, path, bytes)
    }),
    recordFailed: vi.fn(async (_user, _run, key) => {
      order.push(`failed ${key}`)
    }),
    start: vi.fn(async () => {
      order.push('start')
      return 'run-1'
    }),
  }
  const deps: DropboxSyncDeps = {
    auditInfo: vi.fn(),
    auditWarn: vi.fn(),
    client: {
      download: vi.fn(download),
      getAccessToken: vi.fn(async () => 'tok'),
      isConnected: vi.fn(async () => connected),
      listFolder: vi.fn(list),
      listFolderContinue: vi.fn(async () => {
        const next = continued.shift()
        if (!next) throw new Error('no more pages')
        if (next instanceof Error) throw next
        return next
      }),
    },
    getFolder: vi.fn(async () => ({ account_email: null, cursor, folder_path: '/Apps/WahooFitness' })),
    imports,
    now: () => NOW,
    setCursor: vi.fn(async (_user, _folder, value) => {
      order.push(`cursor ${value}`)
      return true
    }),
    upsertSyncState: vi.fn(async (_user, state) => {
      states.push(state)
    }),
  }
  return { deps, imports, order, states }
}

describe('importableFiles', () => {
  test('keeps FIT, GPX and TCX files, gzipped or not, and nothing else', () => {
    const entries: DropboxEntry[] = [
      file('a.fit'),
      file('b.FIT'),
      file('c.fit.gz'),
      file('d.gpx'),
      file('e.tcx.gz'),
      file('notes.txt'),
      { '.tag': 'folder', name: 'sub.fit' },
      { '.tag': 'deleted', name: 'gone.fit' },
    ]
    expect(importableFiles(entries, () => {}).map((f) => f.name)).toEqual([
      'a.fit',
      'b.FIT',
      'c.fit.gz',
      'd.gpx',
      'e.tcx.gz',
    ])
  })

  test('leaves out a file over the size cap and reports it', () => {
    const warn = vi.fn()
    expect(importableFiles([file('big.fit', MAX_ACTIVITY_FILE_BYTES + 1)], warn)).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('syncDropboxFolder', () => {
  test('answers not_connected without a grant and touches nothing', async () => {
    const { deps, states } = setup({ connected: false })
    expect((await syncDropboxFolder('alice', deps)).status).toBe('not_connected')
    expect(states).toEqual([])
  })

  test('a first pass lists the folder and imports every activity file in one run', async () => {
    const { deps, imports, order, states } = setup({
      list: async () => page([file('a.fit'), file('readme.txt')], 'c1', true),
      pages: [page([file('b.fit')], 'c2')],
    })
    const result = await syncDropboxFolder('alice', deps)
    expect(result).toEqual({ files_failed: 0, files_found: 2, files_imported: 2, status: 'success' })
    expect(deps.client.listFolder).toHaveBeenCalledWith('tok', '/Apps/WahooFitness')
    expect(deps.client.listFolderContinue).toHaveBeenCalledWith('tok', 'c1')
    expect(imports.start).toHaveBeenCalledTimes(1)
    expect(order).toEqual([
      'start',
      'import /Apps/WahooFitness/a.fit',
      'cursor c1',
      'import /Apps/WahooFitness/b.fit',
      'cursor c2',
      'complete',
    ])
    expect(deps.client.download).toHaveBeenCalledWith('tok', 'id:a.fit', 100)
    expect(states.at(0)?.status).toBe('syncing')
    expect(states.at(-1)).toEqual({
      data_type: 'files',
      last_sync_time: NOW,
      provider: 'dropbox',
      status: 'idle',
    })
  })

  test('takes a fresh access token for each page', async () => {
    const { deps } = setup({
      list: async () => page([file('a.fit')], 'c1', true),
      pages: [page([file('b.fit')], 'c2')],
    })
    vi.mocked(deps.client.getAccessToken).mockResolvedValueOnce('tok-1').mockResolvedValueOnce('tok-2')
    await syncDropboxFolder('alice', deps)
    expect(deps.client.listFolder).toHaveBeenCalledWith('tok-1', '/Apps/WahooFitness')
    expect(deps.client.listFolderContinue).toHaveBeenCalledWith('tok-2', 'c1')
    expect(vi.mocked(deps.client.download).mock.calls).toEqual([
      ['tok-1', 'id:a.fit', 100],
      ['tok-2', 'id:b.fit', 100],
    ])
    expect(deps.client.getAccessToken).toHaveBeenCalledTimes(2)
  })

  test('continues from the stored cursor', async () => {
    const { deps } = setup({ cursor: 'c0', pages: [page([], 'c1')] })
    await syncDropboxFolder('alice', deps)
    expect(deps.client.listFolder).not.toHaveBeenCalled()
    expect(deps.client.listFolderContinue).toHaveBeenCalledWith('tok', 'c0')
  })

  test('opens no run when nothing new arrived, and still stores the cursor', async () => {
    const { deps, imports, order } = setup({ cursor: 'c0', pages: [page([file('x.txt')], 'c1')] })
    expect((await syncDropboxFolder('alice', deps)).status).toBe('success')
    expect(imports.start).not.toHaveBeenCalled()
    expect(imports.complete).not.toHaveBeenCalled()
    expect(order).toEqual(['cursor c1'])
  })

  test('refreshes the syncing state every ten files of a page', async () => {
    const { deps, states } = setup({
      list: async () =>
        page(
          Array.from({ length: 25 }, (_, i) => file(`${i}.fit`)),
          'c1',
        ),
    })
    await syncDropboxFolder('alice', deps)
    expect(states.map((state) => state.status)).toEqual(['syncing', 'syncing', 'syncing', 'idle'])
  })

  test('a folder setting that cannot be read is recorded as an error', async () => {
    const { deps, states } = setup()
    vi.mocked(deps.getFolder).mockRejectedValue(new Error('db down'))
    expect(await syncDropboxFolder('alice', deps)).toMatchObject({ error: 'db down', status: 'error' })
    expect(states.at(-1)).toMatchObject({ error_message: 'db down', status: 'error' })
  })

  test('a reset cursor lists the folder from the start', async () => {
    const { deps } = setup({
      cursor: 'old',
      list: async () => page([file('a.fit')], 'fresh'),
      pages: [apiError(409, 'reset/..')],
    })
    expect((await syncDropboxFolder('alice', deps)).status).toBe('success')
    expect(deps.client.listFolder).toHaveBeenCalledWith('tok', '/Apps/WahooFitness')
    expect(deps.setCursor).toHaveBeenCalledWith('alice', '/Apps/WahooFitness', 'fresh')
  })

  test('a missing folder is an error that names it', async () => {
    const { deps, states } = setup({
      list: async () => {
        throw apiError(409, 'path/not_found/...')
      },
    })
    const result = await syncDropboxFolder('alice', deps)
    expect(result.status).toBe('error')
    expect(result.error).toBe('Folder /Apps/WahooFitness not found in Dropbox')
    expect(states.at(-1)).toEqual({
      data_type: 'files',
      error_message: 'Folder /Apps/WahooFitness not found in Dropbox',
      provider: 'dropbox',
      status: 'error',
    })
    expect(deps.setCursor).not.toHaveBeenCalled()
  })

  test('a file that fails to download is recorded as failed and the pass goes on', async () => {
    const { deps, order } = setup({
      download: async (_token, path) => {
        if (path === 'id:a.fit') throw apiError(409, 'path/not_found')
        return new Uint8Array([1])
      },
      list: async () => page([file('a.fit'), file('b.fit')], 'c1'),
    })
    const result = await syncDropboxFolder('alice', deps)
    expect(result).toEqual({ files_failed: 1, files_found: 2, files_imported: 1, status: 'success' })
    expect(order).toEqual([
      'start',
      'failed dropbox:id:a.fit',
      'import /Apps/WahooFitness/b.fit',
      'cursor c1',
      'complete',
    ])
  })

  test('a download longer than listed is recorded as failed and the pass goes on', async () => {
    const { deps, imports } = setup({
      download: async (_token, path) => {
        if (path === 'id:a.fit') {
          throw Object.assign(new Error('Dropbox sent more than the 100 bytes it listed'), {
            name: 'DropboxOversizedDownloadError',
          })
        }
        return new Uint8Array([1])
      },
      list: async () => page([file('a.fit'), file('b.fit')], 'c1'),
    })
    expect(await syncDropboxFolder('alice', deps)).toEqual({
      files_failed: 1,
      files_found: 2,
      files_imported: 1,
      status: 'success',
    })
    expect(imports.recordFailed).toHaveBeenCalledWith(
      'alice',
      'run-1',
      'dropbox:id:a.fit',
      '/Apps/WahooFitness/a.fit: Dropbox sent more than the 100 bytes it listed',
    )
    expect(deps.setCursor).toHaveBeenCalledWith('alice', '/Apps/WahooFitness', 'c1')
  })

  test('a page cut short leaves its cursor unstored', async () => {
    const { deps, imports } = setup({
      download: async () => {
        throw apiError(401, 'expired_access_token')
      },
      list: async () => page([file('a.fit')], 'c1'),
    })
    expect((await syncDropboxFolder('alice', deps)).status).toBe('error')
    expect(deps.setCursor).not.toHaveBeenCalled()
    expect(imports.complete).toHaveBeenCalledWith('alice', 'run-1')
  })

  test('a 429 on a download stops the pass, keeps the cursor and holds for Retry-After', async () => {
    const { deps, imports, order, states } = setup({
      download: async (_token, path) => {
        if (path === 'id:b.fit') {
          throw Object.assign(apiError(429, 'too_many_requests'), { retry_after_seconds: 120 })
        }
        return new Uint8Array([1])
      },
      list: async () => page([file('a.fit'), file('b.fit'), file('c.fit')], 'c1'),
    })
    const retryAfter = new Date(NOW.getTime() + 120_000)
    expect(await syncDropboxFolder('alice', deps)).toEqual({
      files_failed: 0,
      files_found: 3,
      files_imported: 1,
      retry_after: retryAfter,
      status: 'rate_limited',
    })
    expect(deps.setCursor).not.toHaveBeenCalled()
    expect(imports.recordFailed).not.toHaveBeenCalled()
    expect(order).toEqual(['start', 'import /Apps/WahooFitness/a.fit', 'complete'])
    expect(states.at(-1)).toEqual({
      data_type: 'files',
      error_message: 'Rate limited by the Dropbox API',
      provider: 'dropbox',
      retry_after: retryAfter,
      status: 'rate_limited',
    })
  })

  test('a 429 without Retry-After holds for five minutes', async () => {
    const { deps } = setup({
      download: async () => {
        throw apiError(429, 'too_many_requests')
      },
      list: async () => page([file('a.fit')], 'c1'),
    })
    expect((await syncDropboxFolder('alice', deps)).retry_after).toEqual(new Date(NOW.getTime() + 300_000))
  })

  test('a huge Retry-After holds for no more than 24 hours', async () => {
    const { deps } = setup({
      list: async () => {
        throw Object.assign(apiError(429, 'too_many_requests'), { retry_after_seconds: 1e12 })
      },
    })
    expect((await syncDropboxFolder('alice', deps)).retry_after).toEqual(
      new Date(NOW.getTime() + 24 * 3600_000),
    )
  })

  test.each([
    ['a 5xx', apiError(503, '')],
    ['a network error', new TypeError('fetch failed')],
    ['a timeout', new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
  ])(
    '%s on a download stops the pass without moving the cursor or failing the file',
    async (_name, error) => {
      const { deps, imports } = setup({
        download: async () => {
          throw error
        },
        list: async () => page([file('a.fit')], 'c1'),
      })
      expect(await syncDropboxFolder('alice', deps)).toMatchObject({ files_failed: 0, status: 'error' })
      expect(deps.setCursor).not.toHaveBeenCalled()
      expect(imports.recordFailed).not.toHaveBeenCalled()
    },
  )

  test('a folder changed during the pass ends it at that page', async () => {
    const { deps } = setup({
      list: async () => page([file('a.fit')], 'c1', true),
      pages: [page([file('b.fit')], 'c2')],
    })
    vi.mocked(deps.setCursor).mockResolvedValue(false)
    expect((await syncDropboxFolder('alice', deps)).status).toBe('success')
    expect(deps.client.listFolderContinue).not.toHaveBeenCalled()
  })

  test('a run closed meanwhile stops the pass before the cursor moves', async () => {
    const { deps } = setup({
      importFile: async () => ({ error: 'This import is no longer open', ok: false, runClosed: true }),
      list: async () => page([file('a.fit')], 'c1'),
    })
    const result = await syncDropboxFolder('alice', deps)
    expect(result.status).toBe('error')
    expect(deps.setCursor).not.toHaveBeenCalled()
  })

  test('counts duplicates as found but not imported', async () => {
    const { deps } = setup({
      importFile: async () => ({ ok: true, outcome: 'duplicate' }),
      list: async () => page([file('a.fit')], 'c1'),
    })
    expect(await syncDropboxFolder('alice', deps)).toEqual({
      files_failed: 0,
      files_found: 1,
      files_imported: 0,
      status: 'success',
    })
  })
})
