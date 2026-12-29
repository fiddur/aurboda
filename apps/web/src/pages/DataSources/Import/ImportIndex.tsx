import type { ArchiveImportRun, ArchiveImportSourceInfo } from '@aurboda/api-spec'

import { archiveImportSources } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'

import { DataSourcesTabs } from '../../../components/DataSourcesTabs'
import { fetchArchiveImports } from '../../../state/api'
import { auth } from '../../../state/auth'
import { LoginRequired } from '../shared'
import { ImportLinkCards } from './ImportLinkCards'
import { isRunning, lastImportText } from './runSummary'
import '../style.css'
import './import.css'

const RUNNING_REFETCH_MS = 4000

function SourceCard({ source, latest }: { source: ArchiveImportSourceInfo; latest?: ArchiveImportRun }) {
  return (
    <a href={`/data-sources/import/${source.id}`} class="source-card">
      <div class="source-card-header">
        <h3>{source.name}</h3>
      </div>
      <p class="source-status-text">{source.archive_name}</p>
      <p class="source-status-text">{latest ? lastImportText(latest, new Date()) : 'Not imported yet'}</p>
    </a>
  )
}

export function ImportIndex() {
  const isLoggedIn = !!auth.value.token
  const runsQuery = useQuery({
    enabled: isLoggedIn,
    queryFn: () => fetchArchiveImports({ limit: 50 }),
    queryKey: ['archiveImports', 'all'],
    refetchInterval: ({ state }) =>
      state.data?.some((run) => isRunning(run, new Date())) ? RUNNING_REFETCH_MS : false,
  })

  if (!isLoggedIn) return <LoginRequired />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Data sources</h1>
        <DataSourcesTabs />
        <p class="page-subtitle">
          Bring in history from a data export. What is already in Aurboda is skipped, so an export can be
          imported again safely.
        </p>
      </div>
      <div class="sources-grid">
        {archiveImportSources.map((source) => (
          <SourceCard
            key={source.id}
            source={source}
            latest={runsQuery.data?.find((run) => run.source === source.id)}
          />
        ))}
        <ImportLinkCards />
      </div>
    </div>
  )
}
