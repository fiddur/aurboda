import type { ArchiveImportOutcome } from '@aurboda/api-spec'

import type { ArchiveImportOrigin } from '../../db/index.ts'
import type { ArchiveImportDeps } from './types.ts'

import { completeArchiveImport, importArchiveBytes, startArchiveImport } from './index.ts'

/** The activity files archive import as a server-side pass (Dropbox) drives it. */
export interface ServerSideActivityFileImports {
  /** Opens the run the pass's files go into, abandoning only an open run of the same origin; answers its id. */
  start: (user: string, origin: Exclude<ArchiveImportOrigin, 'manual'>) => Promise<string>
  importFile: (
    user: string,
    runId: string,
    path: string,
    bytes: Uint8Array,
  ) => Promise<{ ok: true; outcome: ArchiveImportOutcome } | { ok: false; error: string; runClosed: boolean }>
  recordFailed: (user: string, runId: string, key: string, message: string) => Promise<void>
  complete: (user: string, runId: string) => Promise<void>
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A file still importing is waited for rather than answered 503, as a browser upload would retry it. */
export const serverSideActivityFileImports = (
  deps: ArchiveImportDeps,
  pause: (ms: number) => Promise<unknown> = wait,
): ServerSideActivityFileImports => ({
  complete: async (user, runId) => {
    for (;;) {
      const completed = await completeArchiveImport(user, runId, deps)
      if (!completed.ok || completed.value.status !== 'open') return
    }
  },
  importFile: async (user, runId, path, bytes) => {
    for (;;) {
      const result = await importArchiveBytes(user, runId, path, bytes, deps)
      if (result.ok) return { ok: true, outcome: result.value.outcome }
      if (result.status !== 503) {
        return { error: result.error, ok: false, runClosed: result.status === 404 || result.status === 409 }
      }
      await pause((result.retry_after_seconds ?? 1) * 1000)
    }
  },
  recordFailed: (user, runId, key, message) =>
    deps.db.setItemOutcomes(user, runId, [{ key, message, outcome: 'failed' }]),
  start: async (user, origin) => (await startArchiveImport(user, 'activity_files', deps, origin)).id,
})
