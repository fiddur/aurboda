import type { ArchiveImportOutcome, ArchiveImportRun, ArchiveImportSourceInfo } from '@aurboda/api-spec'

import { archiveImportSources } from '@aurboda/api-spec'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRoute } from 'preact-iso'
import { useRef, useState } from 'preact/hooks'

import {
  checkArchiveImportPaths,
  completeArchiveImport,
  fetchArchiveImport,
  fetchArchiveImportItems,
  fetchArchiveImports,
  sendArchiveImportFile,
  startArchiveImport,
} from '../../../state/api'
import { auth } from '../../../state/auth'
import { LoginRequired } from '../shared'
import { type ArchiveListing, openArchive } from './archiveSource'
import { looseFilesArchive } from './looseFiles'
import {
  type ArchiveImportApi,
  type ImportProgress,
  type LocalOutcome,
  percentRead,
  runArchiveImport,
} from './runArchiveImport'
import { retryNote, runSummary } from './runSummary'
import '../style.css'
import './import.css'

const api: ArchiveImportApi = {
  check: checkArchiveImportPaths,
  complete: completeArchiveImport,
  get: fetchArchiveImport,
  sendFile: sendArchiveImportFile,
  start: startArchiveImport,
}

type Status = 'idle' | 'reading' | 'running' | 'done' | 'cancelled' | 'error'

const ARCHIVE_TYPES = [
  '.zip',
  '.tgz',
  '.tar.gz',
  '.tar',
  'application/zip',
  'application/gzip',
  'application/x-gzip',
  'application/x-tar',
].join(',')

const LOOSE_FILE_TYPES = ['.fit', '.gpx', '.tcx', '.gz', '.zip', 'application/zip', 'application/gzip'].join(
  ',',
)

const PHASE_TEXT: Record<ImportProgress['phase'], string> = {
  checking: 'Checking which activities are new…',
  completing: 'Finishing…',
  done: 'Done',
  index: 'Sending the activity list…',
  items: 'Sending activity files…',
  starting: 'Starting…',
}

const LISTED_OUTCOMES: ArchiveImportOutcome[] = ['updated', 'failed', 'skipped']

function RunItems({ run }: { run: ArchiveImportRun }) {
  const itemsQuery = useQuery({
    queryFn: async () =>
      (
        await Promise.all(
          LISTED_OUTCOMES.map((outcome) => fetchArchiveImportItems(run.id, { limit: 500, outcome })),
        )
      ).flat(),
    queryKey: ['archiveImportItems', run.id, run.updated_at],
  })
  if (itemsQuery.isLoading) return <p class="field-description">Loading…</p>
  const items = itemsQuery.data ?? []
  if (items.length === 0) return <p class="field-description">Nothing was updated, skipped or failed.</p>
  return (
    <ul class="archive-import-items">
      {items.map((item) => (
        <li key={item.key} class={`archive-import-item ${item.outcome}`}>
          <span class="archive-import-item-outcome">{item.outcome}</span> <code>{item.key}</code>
          {item.message && <span class="archive-import-item-message"> — {item.message}</span>}
        </li>
      ))}
    </ul>
  )
}

function RunDetails({ run, open }: { run: ArchiveImportRun; open?: boolean }) {
  const [shown, setShown] = useState(!!open)
  return (
    <details
      class="archive-import-run"
      open={open}
      onToggle={(e) => setShown((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        {new Date(run.created_at).toLocaleString()}: {runSummary(run)}
      </summary>
      {run.warnings.length > 0 && (
        <ul class="archive-import-warnings">
          {run.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {shown && <RunItems run={run} />}
    </details>
  )
}

function LocalOutcomes({ local }: { local: LocalOutcome[] }) {
  if (local.length === 0) return null
  return (
    <ul class="archive-import-items">
      {local.map((outcome) => (
        <li key={outcome.path} class={`archive-import-item ${outcome.outcome}`}>
          <span class="archive-import-item-outcome">{outcome.outcome}</span> <code>{outcome.path}</code>
          <span class="archive-import-item-message"> — {outcome.message}</span>
        </li>
      ))}
    </ul>
  )
}

function FinishedRun({ run, local }: { run: ArchiveImportRun; local: LocalOutcome[] }) {
  const retry = retryNote(run, local)
  return (
    <div class="archive-import-summary">
      <p>
        <strong>Import finished:</strong> {runSummary(run)}.
      </p>
      <LocalOutcomes local={local} />
      {retry && <p class="field-description">{retry}</p>}
      <RunDetails run={run} open />
    </div>
  )
}

function Progress({ progress }: { progress: ImportProgress }) {
  const counts = progress.run?.counts
  const localSkipped = progress.local.filter((l) => l.outcome === 'skipped').length
  const localFailed = progress.local.length - localSkipped
  return (
    <div class="archive-import-progress">
      <p>
        {PHASE_TEXT[progress.phase]} {progress.total > 0 && `${progress.sent} of ${progress.total} files`}
        {progress.read !== undefined &&
          progress.phase === 'items' &&
          ` (${progress.read}% of the archive read)`}
      </p>
      <progress max={Math.max(progress.total, 1)} value={progress.sent} />
      {progress.retrying > 0 && (
        <p class="field-description">
          Retrying… a request got no answer in time or met a busy server, and is sent again shortly.
        </p>
      )}
      {counts && (
        <p class="field-description">
          {counts.imported} imported, {counts.updated} updated, {counts.duplicate} already in Aurboda,{' '}
          {counts.skipped + localSkipped} skipped, {counts.failed + localFailed} failed
        </p>
      )}
      <LocalOutcomes local={progress.local} />
    </div>
  )
}

function ReadingArchive({ read }: { read: number | null }) {
  return <p class="field-description">Reading the archive…{read !== null && ` ${read}%`}</p>
}

/** Why a listing holds nothing to import, if it does not. */
const listingError = (info: ArchiveImportSourceInfo, listing: ArchiveListing): string | undefined => {
  if (info.index_paths.length > 0 && listing.index.length === 0) {
    return `This archive holds no activity list. Is it the ${info.archive_name}?`
  }
  if (info.loose_files && listing.items.length === 0) return `No ${info.archive_name} among the files chosen.`
  return undefined
}

function DropZone({
  looseFiles,
  busy,
  onChosen,
}: {
  looseFiles: boolean
  busy: boolean
  onChosen: (files: FileList | null | undefined) => void
}) {
  return (
    <label
      class={`archive-import-drop${busy ? ' disabled' : ''}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        onChosen(e.dataTransfer?.files)
      }}
    >
      <span class="field-description">
        {looseFiles
          ? 'Choose the files (.fit, .gpx, .tcx, gzipped or not) or ZIPs of them, or drop them here.'
          : 'Choose the export (.zip or .tgz), or drop it here.'}
      </span>
      <input
        type="file"
        accept={looseFiles ? LOOSE_FILE_TYPES : ARCHIVE_TYPES}
        multiple={looseFiles}
        disabled={busy}
        onChange={(e) => {
          const input = e.target as HTMLInputElement
          onChosen(input.files)
          input.value = ''
        }}
      />
    </label>
  )
}

function ArchiveImportPage({ info }: { info: ArchiveImportSourceInfo }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<Status>('idle')
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [read, setRead] = useState<number | null>(null)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)

  const runsQuery = useQuery({
    queryFn: () => fetchArchiveImports({ limit: 10, source: info.id }),
    queryKey: ['archiveImports', info.id],
  })

  const busy = status === 'reading' || status === 'running'

  const importFiles = async (files: File[]) => {
    const abort = new AbortController()
    controller.current = abort
    setError('')
    setProgress(null)
    setRead(null)
    setStatus('reading')
    try {
      const archive = info.loose_files ? looseFilesArchive(files) : await openArchive(files[0])
      const listing = await archive.list(info, {
        onProgress: (bytes, size) => setRead(percentRead(bytes, size)),
        signal: abort.signal,
      })
      const nothingToImport = listingError(info, listing)
      if (nothingToImport) {
        setStatus('error')
        setError(nothingToImport)
        return
      }
      setStatus('running')
      setProgress(
        await runArchiveImport({
          api,
          archive,
          info,
          listing,
          onProgress: setProgress,
          signal: abort.signal,
        }),
      )
      setStatus('done')
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatus('cancelled')
      } else {
        setStatus('error')
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      controller.current = null
      void queryClient.invalidateQueries()
    }
  }

  const finished = status === 'done' ? progress?.run : undefined

  const chosen = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? [])
    if (files.length > 0 && !busy) void importFiles(info.loose_files ? files : files.slice(0, 1))
  }

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Import from {info.name}</h1>
      </div>
      <p class="manage-link">
        <a href="/data-sources/import">← Import</a>
      </p>

      <div class="data-source-detail">
        <section class="settings-section">
          <h2>Get your {info.archive_name}</h2>
          <ol class="archive-import-steps">
            {info.how_to_export.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>

        <section class="settings-section">
          <h2>Import it</h2>
          <DropZone looseFiles={info.loose_files === true} busy={busy} onChosen={chosen} />
          {status === 'reading' && <ReadingArchive read={read} />}
          {progress && status !== 'done' && <Progress progress={progress} />}
          {busy && (
            <button
              type="button"
              class="connect-button disconnect-button"
              onClick={() => controller.current?.abort()}
            >
              Cancel
            </button>
          )}
          {status === 'cancelled' && (
            <p class="field-description warning">
              Cancelled. What was sent is kept; choose the same again to go on where it stopped.
            </p>
          )}
          {status === 'error' && <p class="field-description warning">{error}</p>}
          {finished && progress && <FinishedRun run={finished} local={progress.local} />}
        </section>

        {(runsQuery.data?.length ?? 0) > 0 && (
          <section class="settings-section">
            <h2>Earlier imports</h2>
            {runsQuery.data!.map((run) => (
              <RunDetails key={run.id} run={run} />
            ))}
          </section>
        )}
      </div>
    </div>
  )
}

export function ArchiveImport() {
  const { params } = useRoute()
  const info = archiveImportSources.find((source) => source.id === params.source)

  if (!auth.value.token) return <LoginRequired />
  if (!info) {
    return (
      <div class="page page--full data-sources-page">
        <h1>Not found</h1>
        <p>
          There is no import from “{params.source}”.{' '}
          <a href="/data-sources/import">See what can be imported</a>.
        </p>
      </div>
    )
  }
  return <ArchiveImportPage info={info} />
}
