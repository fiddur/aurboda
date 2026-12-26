import { describe, expect, test, vi } from 'vitest'

import type { ServerSideActivityFileImports } from '../archive-imports/server-side.ts'

import { importRemoteFile, isActivityFilePath } from './remote-import.ts'

const bytes = new Uint8Array([1])
const file = { key: 'cloud:1', path: '/Sport/a.fit' }

type ImportAnswer = Awaited<ReturnType<ServerSideActivityFileImports['importFile']>>

const setup = (answer: ImportAnswer) => {
  const imports = {
    complete: vi.fn(async () => {}),
    importFile: vi.fn(async () => answer),
    recordFailed: vi.fn(async () => {}),
    start: vi.fn(async () => 'run-1'),
  } satisfies ServerSideActivityFileImports
  const run = (download = async () => bytes, isFileError = () => true) =>
    importRemoteFile(imports, 'alice', async () => 'run-1', file, download, isFileError)
  return { imports, run }
}

test.each([
  ['/a.fit', true],
  ['/Sport/B.GPX', true],
  ['/c.tcx.gz', true],
  ['/notes.txt', false],
  ['/all.zip', false],
])('isActivityFilePath(%s) is %s', (path, expected) => {
  expect(isActivityFilePath(path)).toBe(expected)
})

describe('importRemoteFile', () => {
  test.each([
    ['imported', 'imported'],
    ['updated', 'imported'],
    ['duplicate', 'other'],
    ['failed', 'failed'],
  ] as const)('an outcome of %s is %s', async (outcome, expected) => {
    const { imports, run } = setup({ ok: true, outcome })
    expect(await run()).toBe(expected)
    expect(imports.importFile).toHaveBeenCalledWith('alice', 'run-1', '/Sport/a.fit', bytes)
    expect(imports.recordFailed).not.toHaveBeenCalled()
  })

  test('records a file the importer refuses', async () => {
    const { imports, run } = setup({ error: 'Too large', ok: false, runClosed: false })
    expect(await run()).toBe('failed')
    expect(imports.recordFailed).toHaveBeenCalledWith('alice', 'run-1', 'cloud:1', '/Sport/a.fit: Too large')
  })

  test('throws when the run was closed', async () => {
    const { imports, run } = setup({ error: 'No longer open', ok: false, runClosed: true })
    await expect(run()).rejects.toThrow('The import of this sync was closed: No longer open')
    expect(imports.recordFailed).not.toHaveBeenCalled()
  })

  test('records a download error of the file, and throws any other on', async () => {
    const { imports, run } = setup({ ok: true, outcome: 'imported' })
    const download = async () => {
      throw new Error('gone')
    }
    await expect(run(download, () => false)).rejects.toThrow('gone')
    expect(imports.recordFailed).not.toHaveBeenCalled()
    expect(await run(download)).toBe('failed')
    expect(imports.recordFailed).toHaveBeenCalledWith('alice', 'run-1', 'cloud:1', '/Sport/a.fit: gone')
    expect(imports.importFile).not.toHaveBeenCalled()
  })
})
