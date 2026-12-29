// @vitest-environment jsdom
import type { ArchiveImportRun } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider, Route, Router } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' } },
  checkArchiveImportPaths: vi.fn(),
  completeArchiveImport: vi.fn(),
  fetchArchiveImport: vi.fn(),
  fetchArchiveImportItems: vi.fn(),
  fetchArchiveImports: vi.fn(),
  sendArchiveImportFile: vi.fn(),
  startArchiveImport: vi.fn(),
}))
vi.mock('../../../state/api', () => mocks)
vi.mock('../../../state/auth', () => mocks)
vi.mock('../shared', () => ({ LoginRequired: () => null }))

import { ArchiveImport } from './ArchiveImport'
import { ImportIndex } from './ImportIndex'
import { runsInThisTab } from './runsInThisTab'

const run = (fields: Partial<ArchiveImportRun> = {}): ArchiveImportRun => ({
  counts: { duplicate: 0, failed: 0, imported: 12, indexed: 0, skipped: 0, updated: 0 },
  created_at: new Date().toISOString(),
  id: 'r1',
  source: 'activity_files',
  status: 'open',
  updated_at: new Date().toISOString(),
  warnings: [],
  ...fields,
})

const root = document.createElement('div')
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const settle = async () => {
  for (let round = 0; round < 6; round++) await pass(5)
}
let client: QueryClient
const open = async (address: string) => {
  act(() => render(null, root))
  history.replaceState(null, '', address)
  const pages = [
    h(Route, { component: ImportIndex, path: '/data-sources/import' }),
    h(Route, { component: ArchiveImport, path: '/data-sources/import/:source' }),
  ]
  act(() =>
    render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Router, null, pages))), root),
  )
  await settle()
}
const earlier = () => [...root.querySelectorAll('.archive-import-run summary')].map((s) => s.textContent)
const chooseFile = async () => {
  const input = root.querySelector<HTMLInputElement>('.archive-import-drop input')!
  Object.defineProperty(input, 'files', { value: [new File(['<gpx/>'], 'ride.gpx')] })
  act(() => void input.dispatchEvent(new Event('change', { bubbles: true })))
  await settle()
}
const holdStart = () => {
  const started = Promise.withResolvers<ArchiveImportRun>()
  mocks.startArchiveImport.mockReturnValue(started.promise)
  mocks.checkArchiveImportPaths.mockReturnValue(new Promise(() => {}))
  return started
}

beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
  runsInThisTab.value = new Map()
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } } })
  mocks.fetchArchiveImports.mockResolvedValue([])
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('ArchiveImport', () => {
  it('says that an import started elsewhere is running, and follows it until it is done', async () => {
    mocks.fetchArchiveImports.mockResolvedValue([run({ source: 'strava' })])
    await open('/data-sources/import/strava')
    expect(earlier()).toEqual([expect.stringContaining('12 imported (running)')])
    expect(root.textContent).toContain('An import is running. Choosing a file stops it.')

    mocks.fetchArchiveImports.mockResolvedValue([run({ source: 'strava', status: 'completed' })])
    await pass(5000)
    expect(earlier()).toEqual([expect.stringMatching(/12 imported$/)])
    expect(root.textContent).not.toContain('An import is running')

    await pass(60_000)
    expect(mocks.fetchArchiveImports).toHaveBeenCalledTimes(2)
  })

  it('says nothing about an import that did not finish and is not running', async () => {
    runsInThisTab.value = new Map([['r1', 'stopped']])
    mocks.fetchArchiveImports.mockResolvedValue([run()])
    await open('/data-sources/import/activity_files')
    expect(earlier()).toEqual([expect.stringContaining('12 imported (not finished)')])
    expect(root.textContent).not.toContain('An import is running')
  })

  it('has no notice on the page that shows the progress of the import, and one after coming back', async () => {
    const started = holdStart()
    await open('/data-sources/import/activity_files')
    await chooseFile()
    mocks.fetchArchiveImports.mockResolvedValue([run()])
    started.resolve(run())
    await settle()
    expect(root.querySelector('.archive-import-progress')).not.toBeNull()
    expect(earlier()).toEqual([expect.stringContaining('12 imported (running)')])
    expect(root.textContent).not.toContain('An import is running')

    await open('/data-sources/import/activity_files')
    expect(root.textContent).toContain('An import is running. Choosing a file stops it.')
  })

  it('tells an open Import history of the import once it has started', async () => {
    const started = holdStart()
    await open('/data-sources/import/activity_files')
    await chooseFile()
    await open('/data-sources/import')
    const card = () => root.querySelector('a[href="/data-sources/import/activity_files"]')!
    expect(card().textContent).toContain('Not imported yet')

    mocks.fetchArchiveImports.mockResolvedValue([run()])
    started.resolve(run())
    await settle()
    expect(card().textContent).toContain('Import running: 12 imported')
  })
})
