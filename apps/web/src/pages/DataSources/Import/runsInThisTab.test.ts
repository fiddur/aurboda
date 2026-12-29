import type { ArchiveImportRun } from '@aurboda/api-spec'

import { expect, test, vi } from 'vitest'

import type { ArchiveImportApi } from './runArchiveImport'

import { runsInThisTab, trackRun } from './runsInThisTab'

const apiStarting = (id: string): ArchiveImportApi => ({
  check: vi.fn(),
  complete: vi.fn(),
  get: vi.fn(),
  sendFile: vi.fn(),
  start: vi.fn(async () => ({ id }) as ArchiveImportRun),
})

test('a run is running from its start until it is cancelled or fails', async () => {
  const cancelled = trackRun(apiStarting('r1'), async (api) => {
    await api.start('strava')
    expect(runsInThisTab.value.get('r1')).toBe('running')
    throw new DOMException('Cancelled', 'AbortError')
  })
  await expect(cancelled).rejects.toThrow('Cancelled')
  expect(runsInThisTab.value.get('r1')).toBe('stopped')

  const goneOnWith = trackRun(apiStarting('r1'), (api) => api.start('strava'))
  await expect(goneOnWith).resolves.toEqual({ id: 'r1' })
  expect(runsInThisTab.value.get('r1')).toBe('running')
})

test('an import that could not start leaves nothing behind', async () => {
  const before = runsInThisTab.value
  const api = { ...apiStarting('r2'), start: vi.fn().mockRejectedValue(new Error('Server away')) }
  await expect(trackRun(api, (tracked) => tracked.start('strava'))).rejects.toThrow('Server away')
  expect(runsInThisTab.value).toBe(before)
})
