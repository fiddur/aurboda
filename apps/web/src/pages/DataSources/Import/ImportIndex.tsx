import type { ArchiveImportRun, ArchiveImportSourceInfo } from '@aurboda/api-spec'

import { archiveImportSources } from '@aurboda/api-spec'

import { DataSourcesTabs } from '../../../components/DataSourcesTabs'
import { auth } from '../../../state/auth'
import { LoginRequired } from '../shared'
import { ImportLinkCards } from './ImportLinkCards'
import { runsInThisTab } from './runsInThisTab'
import { lastImportText } from './runSummary'
import { useImportRuns } from './useImportRuns'
import '../style.css'
import './import.css'

function SourceCard({
  source,
  latest,
  loadedAt,
}: {
  source: ArchiveImportSourceInfo
  latest?: ArchiveImportRun
  loadedAt: Date
}) {
  return (
    <a href={`/data-sources/import/${source.id}`} class="source-card">
      <div class="source-card-header">
        <h3>{source.name}</h3>
      </div>
      <p class="source-status-text">{source.archive_name}</p>
      <p class="source-status-text">
        {latest ? lastImportText(latest, loadedAt, runsInThisTab.value) : 'Not imported yet'}
      </p>
    </a>
  )
}

export function ImportIndex() {
  const isLoggedIn = !!auth.value.token
  const { loadedAt, runs } = useImportRuns({ limit: 50 }, isLoggedIn)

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
            latest={runs.find((run) => run.source === source.id)}
            loadedAt={loadedAt}
          />
        ))}
        <ImportLinkCards />
      </div>
    </div>
  )
}
