import type { ArchiveImportRun } from '@aurboda/api-spec'

import { signal } from '@preact/signals'

import type { ArchiveImportApi } from './runArchiveImport'

export type RunsInThisTab = ReadonlyMap<ArchiveImportRun['id'], 'running' | 'stopped'>

/**
 * The imports this tab started, which go on when their page is left. The server keeps a run `open` both while
 * files come in and after it was cancelled or failed, so only the tab knows which it is.
 */
export const runsInThisTab = signal<RunsInThisTab>(new Map())

const note = (id: ArchiveImportRun['id'], state: 'running' | 'stopped') => {
  runsInThisTab.value = new Map(runsInThisTab.value).set(id, state)
}

export const trackRun = async <T>(
  api: ArchiveImportApi,
  work: (api: ArchiveImportApi) => Promise<T>,
  onStarted: () => void = () => {},
): Promise<T> => {
  let id: ArchiveImportRun['id'] | undefined
  const start: ArchiveImportApi['start'] = async (source) => {
    const run = await api.start(source)
    id = run.id
    note(id, 'running')
    onStarted()
    return run
  }
  try {
    return await work({ ...api, start })
  } catch (error) {
    if (id !== undefined) note(id, 'stopped')
    throw error
  }
}
