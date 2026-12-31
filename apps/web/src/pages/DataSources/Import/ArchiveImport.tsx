import type { ArchiveImportOutcome, ArchiveImportRun, ArchiveImportSourceInfo } from '@aurboda/api-spec'

import { archiveImportSources, isSplitXmlPath } from '@aurboda/api-spec'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRoute } from 'preact-iso'
import { useRef, useState } from 'preact/hooks'

import {
  checkArchiveImportPaths,
  completeArchiveImport,
  fetchArchiveImport,
  fetchArchiveImportItems,
  sendArchiveImportFile,
  startArchiveImport,
} from '../../../state/api'
import { auth } from '../../../state/auth'
import { useHeldPage } from '../../../state/page-hold'
import { usePageTitle } from '../../../utils/pageTitle'
import { LoginRequired } from '../shared'
import { type ArchiveListing, type ArchiveSource, openArchive } from './archiveSource'
import { looseFileChoice, looseFilesArchive } from './looseFiles'
import {
  type ArchiveImportApi,
  type ImportProgress,
  type LocalOutcome,
  percentRead,
  runArchiveImport,
  scanXmlSources,
  type SourceCount,
} from './runArchiveImport'
import { runsInThisTab, trackRun } from './runsInThisTab'
import { isRunning, retryNote, runLine, runningNotice, runSummary } from './runSummary'
import { stepParts } from './stepLinks'
import { useImportRuns } from './useImportRuns'
import '../style.css'
import './import.css'

const api: ArchiveImportApi = {
  check: checkArchiveImportPaths,
  complete: completeArchiveImport,
  get: fetchArchiveImport,
  sendFile: sendArchiveImportFile,
  start: startArchiveImport,
}

type Status = 'idle' | 'reading' | 'scanning' | 'choosing' | 'running' | 'done' | 'cancelled' | 'error'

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
    placeholderData: keepPreviousData,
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

function RunDetails({ run, text, open }: { run: ArchiveImportRun; text: string; open?: boolean }) {
  const [shown, setShown] = useState(!!open)
  return (
    <details
      class="archive-import-run"
      open={open}
      onToggle={(e) => setShown((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        {new Date(run.created_at).toLocaleString()}: {text}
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
      <RunDetails run={run} text={runSummary(run)} open />
    </div>
  )
}

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

function Progress({ progress }: { progress: ImportProgress }) {
  const counts = progress.run?.counts
  const localSkipped = progress.local.filter((l) => l.outcome === 'skipped').length
  const localFailed = progress.local.length - localSkipped
  const { splitting } = progress
  return (
    <div class="archive-import-progress">
      {splitting ? (
        <p>
          Sending {fileName(splitting.path)} in parts: {splitting.read}% of it read, {progress.sent} parts and
          files sent
        </p>
      ) : (
        <p>
          {PHASE_TEXT[progress.phase]} {progress.total > 0 && `${progress.sent} of ${progress.total} files`}
          {progress.read !== undefined &&
            progress.phase === 'items' &&
            ` (${progress.read}% of the archive read)`}
        </p>
      )}
      {splitting ? (
        <progress max={100} value={splitting.read} />
      ) : (
        <progress max={Math.max(progress.total, 1)} value={progress.sent} />
      )}
      {progress.retrying > 0 && (
        <p class="field-description">
          Retrying… a request got no answer in time or met a busy server, and is sent again shortly.
        </p>
      )}
      {progress.working > 0 && (
        <p class="field-description">Aurboda is still importing a large file; this page waits for it.</p>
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

function ScanningSources({ read }: { read: number | null }) {
  return (
    <p class="field-description">
      Finding the apps and devices the data comes from…{read !== null && ` ${read}%`}
    </p>
  )
}

function SourcePicker({
  sources,
  leftOut,
  onToggle,
  onImport,
  onCancel,
}: {
  sources: SourceCount[]
  leftOut: ReadonlySet<string>
  onToggle: (name: string) => void
  onImport: () => void
  onCancel: () => void
}) {
  return (
    <div class="archive-import-sources">
      <p class="field-description">
        The apps and devices the data comes from. Untick those whose data reaches Aurboda another way already,
        such as a Garmin or Oura that also writes to Apple Health.
      </p>
      <ul>
        {sources.map(({ count, name }) => (
          <li key={name}>
            <label>
              <input type="checkbox" checked={!leftOut.has(name)} onChange={() => onToggle(name)} /> {name}{' '}
              <span class="field-description">({count.toLocaleString()} entries)</span>
            </label>
          </li>
        ))}
      </ul>
      <div class="archive-import-actions">
        <button
          type="button"
          class="connect-button"
          disabled={sources.every((source) => leftOut.has(source.name))}
          onClick={onImport}
        >
          Import
        </button>
        <button type="button" class="connect-button disconnect-button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

/** Why a listing holds nothing to import, if it does not. */
const listingError = (info: ArchiveImportSourceInfo, listing: ArchiveListing): string | undefined => {
  if (info.index_paths.length > 0 && listing.index.length === 0) {
    return `This archive holds no activity list. Is it the ${info.archive_name}?`
  }
  if (info.loose_files && listing.items.length === 0) return `No ${info.archive_name} among the files chosen.`
  if (info.split_xml_paths.length > 0 && !listing.items.some((item) => isSplitXmlPath(info, item.path))) {
    return `This archive holds no export.xml. Is it the ${info.archive_name}?`
  }
  return undefined
}

function DropZone({
  info,
  busy,
  onChosen,
}: {
  info: ArchiveImportSourceInfo
  busy: boolean
  onChosen: (files: FileList | null | undefined) => void
}) {
  const looseFiles = info.loose_files === true
  const choice = looseFiles ? looseFileChoice(info.id) : undefined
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
        {choice ? choice.text : 'Choose the export (.zip or .tgz), or drop it here.'}
      </span>
      <input
        type="file"
        accept={choice ? choice.accept : ARCHIVE_TYPES}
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

function ZipPassword({
  value,
  busy,
  onChange,
}: {
  value: string
  busy: boolean
  onChange: (value: string) => void
}) {
  return (
    <label class="archive-import-password">
      <span class="field-description">Password, if the ZIP is encrypted (it stays in your browser)</span>
      <input
        type="password"
        autocomplete="off"
        value={value}
        disabled={busy}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)}
      />
    </label>
  )
}

function ImportOutcome({
  status,
  error,
  progress,
}: {
  status: Status
  error: string
  progress: ImportProgress | null
}) {
  if (status === 'cancelled') {
    return (
      <p class="field-description warning">
        Cancelled. What was sent is kept; choose the same again to go on where it stopped.
      </p>
    )
  }
  if (status === 'error') return <p class="field-description warning">{error}</p>
  const finished = status === 'done' ? progress?.run : undefined
  if (!finished || !progress) return null
  return <FinishedRun run={finished} local={progress.local} />
}

function ArchiveImportPage({ info }: { info: ArchiveImportSourceInfo }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<Status>('idle')
  useHeldPage(status !== 'idle')
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [read, setRead] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [sources, setSources] = useState<SourceCount[]>([])
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set())
  const [password, setPassword] = useState('')
  const controller = useRef<AbortController | null>(null)
  const chosenArchive = useRef<{ archive: ArchiveSource; listing: ArchiveListing } | null>(null)

  const { loadedAt, runs } = useImportRuns({ limit: 10, source: info.id })

  const busy = status === 'reading' || status === 'scanning' || status === 'running'
  const runningElsewhere =
    status === 'running'
      ? undefined
      : runs.find((run) => run.id !== progress?.run?.id && isRunning(run, loadedAt, runsInThisTab.value))

  const runImport = async (
    archive: ArchiveSource,
    listing: ArchiveListing,
    excludedSources: ReadonlySet<string>,
    signal: AbortSignal,
  ) => {
    setStatus('running')
    setProgress(
      await trackRun(
        api,
        (tracked) =>
          runArchiveImport({
            api: tracked,
            archive,
            excludedSources,
            info,
            listing,
            onProgress: setProgress,
            signal,
          }),
        () => void queryClient.invalidateQueries({ queryKey: ['archiveImports'] }),
      ),
    )
    setStatus('done')
    setPassword('')
  }

  const guarded = async (work: (signal: AbortSignal) => Promise<void>) => {
    const abort = new AbortController()
    controller.current = abort
    setError('')
    try {
      await work(abort.signal)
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

  const importFiles = (files: File[]) =>
    guarded(async (signal) => {
      chosenArchive.current = null
      setProgress(null)
      setRead(null)
      setStatus('reading')
      const archive = info.loose_files
        ? looseFilesArchive(files)
        : await openArchive(files[0], password || undefined)
      const listing = await archive.list(info, {
        onProgress: (bytes, size) => setRead(percentRead(bytes, size)),
        signal,
      })
      const nothingToImport = listingError(info, listing)
      if (nothingToImport) {
        setStatus('error')
        setError(nothingToImport)
        return
      }
      if (info.split_xml_paths.length > 0) {
        setRead(null)
        setStatus('scanning')
        const found = await scanXmlSources(info, archive, listing, {
          onProgress: (bytes, size) => setRead(percentRead(bytes, size)),
          signal,
        })
        if (found.length > 1) {
          chosenArchive.current = { archive, listing }
          setSources(found)
          setLeftOut(new Set())
          setStatus('choosing')
          return
        }
      }
      await runImport(archive, listing, new Set(), signal)
    })

  const importChosen = () => {
    const chosen = chosenArchive.current
    if (!chosen) return
    chosenArchive.current = null
    void guarded((signal) => runImport(chosen.archive, chosen.listing, leftOut, signal))
  }

  const toggleSource = (name: string) => {
    const next = new Set(leftOut)
    if (!next.delete(name)) next.add(name)
    setLeftOut(next)
  }

  const chosen = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? [])
    if (files.length > 0 && !busy) void importFiles(info.loose_files ? files : files.slice(0, 1))
  }

  const title = `Import from ${info.name}`
  usePageTitle(title)

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>{title}</h1>
      </div>
      <p class="manage-link">
        <a href="/data-sources/import">← Import history</a>
      </p>

      <div class="data-source-detail">
        {info.id === 'apple_health' && (
          <p class="section-description">
            For continuous sync from an iPhone,{' '}
            <a href="/data-sources/health-bridge">pair the Health Bridge app</a>.
          </p>
        )}
        <section class="settings-section">
          <h2>Get your {info.archive_name}</h2>
          <ol class="archive-import-steps">
            {info.how_to_export.map((step) => (
              <li key={step}>
                {stepParts(step).map((part) =>
                  typeof part === 'string' ? (
                    part
                  ) : (
                    <a key={part.href} href={part.href} target="_blank" rel="noopener noreferrer">
                      {part.label}
                    </a>
                  ),
                )}
              </li>
            ))}
          </ol>
        </section>

        <section class="settings-section">
          <h2>Import it</h2>
          {info.zip_password && <ZipPassword value={password} busy={busy} onChange={setPassword} />}
          {runningElsewhere && (
            <p class="field-description warning">{runningNotice(runningElsewhere, runsInThisTab.value)}</p>
          )}
          <DropZone info={info} busy={busy} onChosen={chosen} />
          {status === 'reading' && <ReadingArchive read={read} />}
          {status === 'scanning' && <ScanningSources read={read} />}
          {status === 'choosing' && (
            <SourcePicker
              sources={sources}
              leftOut={leftOut}
              onToggle={toggleSource}
              onImport={importChosen}
              onCancel={() => {
                chosenArchive.current = null
                setStatus('idle')
              }}
            />
          )}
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
          <ImportOutcome status={status} error={error} progress={progress} />
        </section>

        {runs.length > 0 && (
          <section class="settings-section">
            <h2>Earlier imports</h2>
            {runs.map((run) => (
              <RunDetails key={run.id} run={run} text={runLine(run, loadedAt, runsInThisTab.value)} />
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
