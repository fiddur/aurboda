// @vitest-environment jsdom
import type { ArchiveImportRun } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' } },
  fetchArchiveImports: vi.fn(),
  fetchDataSourcesOverview: vi.fn(),
}))
vi.mock('../../../state/api', () => mocks)
vi.mock('../../../state/auth', () => mocks)
vi.mock('../shared', () => ({ LoginRequired: () => null, SyncIntervalField: () => null }))

import { DataSources } from '../index'
import { ImportIndex } from './ImportIndex'
import { runsInThisTab } from './runsInThisTab'

const run = (fields: Partial<ArchiveImportRun>): ArchiveImportRun => ({
  counts: { duplicate: 0, failed: 0, imported: 12, indexed: 0, skipped: 0, updated: 0 },
  created_at: new Date().toISOString(),
  id: 'r1',
  source: 'strava',
  status: 'completed',
  updated_at: new Date().toISOString(),
  warnings: [],
  ...fields,
})

const root = document.createElement('div')
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } } })
const open = async (page: () => preact.JSX.Element, address: string, client = newClient()) => {
  history.replaceState(null, '', address)
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(page, null))), root))
  for (let round = 0; round < 4; round++) await pass(5)
}
const tabs = () =>
  [...root.querySelectorAll('.tabs a')].map((a) => [
    a.textContent,
    a.getAttribute('href'),
    a.getAttribute('aria-current'),
  ])
const card = (source: string) => root.querySelector(`a[href="/data-sources/import/${source}"]`)!

beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
  runsInThisTab.value = new Map()
  mocks.fetchArchiveImports.mockResolvedValue([run({})])
  mocks.fetchDataSourcesOverview.mockResolvedValue({ groups: [], kinds: [], sources: [] })
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('the Data sources tabs', () => {
  it('lead to live sync and to the imports, which are not on the first tab', async () => {
    await open(DataSources, '/data-sources')
    expect(root.querySelector('h1')!.textContent).toBe('Data sources')
    expect(tabs()).toEqual([
      ['Live sync', '/data-sources', 'page'],
      ['Import history', '/data-sources/import', null],
    ])
    expect(card('strava')).toBeNull()
  })

  it('keep the page embedded', async () => {
    await open(ImportIndex, '/data-sources/import?embed=1')
    expect(root.querySelector('h1')!.textContent).toBe('Data sources')
    expect(tabs()).toEqual([
      ['Live sync', '/data-sources?embed=1', null],
      ['Import history', '/data-sources/import?embed=1', 'page'],
    ])
  })
})

describe('ImportIndex', () => {
  it('shows a running import as running, and follows it until it is done', async () => {
    mocks.fetchArchiveImports.mockResolvedValue([run({ status: 'open' })])
    await open(ImportIndex, '/data-sources/import')
    expect(card('strava').textContent).toContain('Import running: 12 imported')

    mocks.fetchArchiveImports.mockResolvedValue([run({})])
    await pass(5000)
    expect(card('strava').textContent).toContain('Last import')
    expect(mocks.fetchArchiveImports).toHaveBeenCalledTimes(2)

    await pass(60_000)
    expect(mocks.fetchArchiveImports).toHaveBeenCalledTimes(2)
  })

  it('shows an import started after the list was loaded', async () => {
    const client = newClient()
    await open(ImportIndex, '/data-sources/import', client)
    expect(card('garmin').textContent).toContain('Not imported yet')
    act(() => render(null, root))

    mocks.fetchArchiveImports.mockResolvedValue([run({ id: 'r2', source: 'garmin', status: 'open' })])
    await open(ImportIndex, '/data-sources/import', client)
    expect(card('garmin').textContent).toContain('Import running: 12 imported')
  })

  it('stops calling an import running as soon as it is cancelled in this tab', async () => {
    mocks.fetchArchiveImports.mockResolvedValue([run({ status: 'open' })])
    runsInThisTab.value = new Map([['r1', 'running']])
    await open(ImportIndex, '/data-sources/import')
    expect(card('strava').textContent).toContain('Import running: 12 imported')

    act(() => void (runsInThisTab.value = new Map([['r1', 'stopped']])))
    expect(card('strava').textContent).toContain('12 imported (not finished)')
  })

  it('stops calling an import running when nothing has come in for ten minutes', async () => {
    mocks.fetchArchiveImports.mockResolvedValue([run({ status: 'open' })])
    await open(ImportIndex, '/data-sources/import')
    await pass(9 * 60_000)
    expect(card('strava').textContent).toContain('Import running')
    await pass(60_000 + 4000)
    expect(card('strava').textContent).toContain('12 imported (not finished)')
  })

  it('says which sources have no import yet', async () => {
    await open(ImportIndex, '/data-sources/import')
    expect(card('garmin').textContent).toContain('Not imported yet')
  })
})
