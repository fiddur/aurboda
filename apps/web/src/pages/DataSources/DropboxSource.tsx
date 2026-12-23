import type { ProviderSyncStatus } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'preact/hooks'

import { fetchDropboxFolder, syncProvider, updateDropboxFolder } from '../../state/api'
import { dropboxFolderError } from './dropbox'
import { OAuthConnectionSection } from './OAuthConnectionSection'
import { syncStartText, syncStatusQueryKey } from './oauthSource'
import {
  type DataTypeItem,
  DataTypesList,
  LoginRequiredToFinish,
  type SaveStatus,
  SaveStatusIndicator,
  StatusBanner,
  SyncIntervalField,
  SyncStatusBar,
} from './shared'
import { useOAuthSource } from './useOAuthSource'
import './style.css'

const DATA_TYPES: DataTypeItem[] = [
  { label: 'Activities from FIT, GPX and TCX files (gzipped or not) in one folder and its subfolders' },
  { label: 'Heart rate, cadence, power, speed and elevation samples' },
  { label: 'GPS routes and locations' },
]

function DropboxFolderField({ folderPath }: { folderPath: string }) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(folderPath)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })
  useEffect(() => setValue(folderPath), [folderPath])

  const save = useCallback(async () => {
    if (value.trim() === folderPath) return
    const invalid = dropboxFolderError(value)
    if (invalid) {
      setSaveStatus({ error: invalid, status: 'error' })
      return
    }
    setSaveStatus({ status: 'saving' })
    try {
      queryClient.setQueryData(['dropboxFolder'], await updateDropboxFolder(value))
      setSaveStatus({ status: 'saved' })
    } catch (err) {
      setSaveStatus({ error: err instanceof Error ? err.message : 'Failed to save', status: 'error' })
    }
  }, [folderPath, queryClient, value])

  return (
    <section class="settings-section">
      <div class="section-header-row">
        <h2>Folder</h2>
        <SaveStatusIndicator state={saveStatus} />
      </div>
      <div class="form-field">
        <input
          type="text"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          onBlur={save}
          placeholder="/Apps/WahooFitness"
        />
        <p class="field-description">
          The folder whose activity files are imported, with its subfolders. Wahoo app: Settings → Connected
          apps → Dropbox; rides land in <code>/Apps/WahooFitness</code>. Saves automatically when you leave
          the field; a new folder is read from the start at the next sync.
        </p>
      </div>
    </section>
  )
}

function DropboxSyncSection({
  syncStates,
  syncStatusLoading,
}: {
  syncStates: ProviderSyncStatus[] | undefined
  syncStatusLoading: boolean
}) {
  const queryClient = useQueryClient()
  const [message, setMessage] = useState<string | null>(null)

  const handleSyncNow = useCallback(async () => {
    setMessage(null)
    const response = await syncProvider('dropbox')
    setMessage(syncStartText(response.status, 'Dropbox'))
    await queryClient.invalidateQueries({ queryKey: syncStatusQueryKey('dropbox') })
  }, [queryClient])

  return (
    <section class="settings-section">
      <SyncStatusBar states={syncStates} isLoading={syncStatusLoading} onSyncNow={handleSyncNow} />
      {message && <p class="garmin-sync-message">{message}</p>}
      <p class="field-description">
        Each sync that finds new files shows in the{' '}
        <a href="/data-sources/import/activity_files">activity files import history</a>.
      </p>
    </section>
  )
}

export function DropboxSource() {
  const queryClient = useQueryClient()
  const { isConfigured, isConnected, isLoading, isLoggedIn, refresh, syncStatus, syncStatusLoading } =
    useOAuthSource('dropbox')

  const { data: folder } = useQuery({
    enabled: isLoggedIn,
    queryFn: fetchDropboxFolder,
    queryKey: ['dropboxFolder'],
  })

  const refreshWithFolder = useCallback(async () => {
    await refresh()
    await queryClient.invalidateQueries({ queryKey: ['dropboxFolder'] })
  }, [queryClient, refresh])

  if (!isLoggedIn) return <LoginRequiredToFinish provider="dropbox" providerName="Dropbox" />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Dropbox</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          Apps such as{' '}
          <a href="https://www.wahoofitness.com/" target="_blank" rel="noopener noreferrer">
            Wahoo
          </a>{' '}
          save every finished workout as a file in your{' '}
          <a href="https://www.dropbox.com/" target="_blank" rel="noopener noreferrer">
            Dropbox
          </a>
          . Aurboda checks the folder you choose in the background and imports each new file the same way as
          an activity file upload; a file it has seen before is not imported twice. The first sync imports
          everything already in the folder.
        </p>

        <DataTypesList types={DATA_TYPES} />
        <StatusBanner
          connected={isConnected}
          label={isConnected ? 'Dropbox is connected' : 'Dropbox not connected'}
        />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/dropbox.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Dropbox integration documentation
          </a>
        </div>

        {isConnected && (
          <DropboxSyncSection syncStates={syncStatus?.states} syncStatusLoading={syncStatusLoading} />
        )}

        {isLoading ? (
          <div class="loading">Loading...</div>
        ) : (
          <>
            <OAuthConnectionSection
              provider="dropbox"
              providerName="Dropbox"
              isConfigured={isConfigured}
              isConnected={isConnected}
              onChanged={refreshWithFolder}
              connectedText={`Connected${folder?.account_email ? ` as ${folder.account_email}` : ''}`}
              notConfiguredText="Dropbox is not configured on the server. Ask your administrator to set the Dropbox app key and secret in server settings."
              connectDescription={
                <>
                  You will be redirected to Dropbox to let Aurboda read your files.{' '}
                  <span class="field-description warning">
                    Dropbox has no permission for a single folder of another app, so what you grant is read
                    access to your whole Dropbox.
                  </span>{' '}
                  If your files come from Wahoo, <a href="/data-sources/wahoo">connecting Wahoo itself</a>{' '}
                  grants access to your profile and workouts only. Aurboda reads only the folder you choose
                  below and its subfolders, only FIT, GPX and TCX files, and never writes to your Dropbox.
                </>
              }
            />
            {folder && <DropboxFolderField folderPath={folder.folder_path} />}
            <SyncIntervalField provider="dropbox" />
          </>
        )}
      </div>
    </div>
  )
}
