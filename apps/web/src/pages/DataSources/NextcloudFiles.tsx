import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'preact/hooks'

import {
  apiErrorMessage,
  fetchNextcloudFilesFolder,
  fetchNextcloudFolders,
  updateNextcloudFilesFolder,
} from '../../state/api'
import { folderBreadcrumbs, folderLabel, parentFolder } from './nextcloud'
import { type SaveStatus, SaveStatusIndicator } from './shared'
import './nextcloudFiles.scss'

export const NEXTCLOUD_FILES_FOLDER_KEY = ['nextcloudFilesFolder']
export const NEXTCLOUD_FOLDERS_KEY = ['nextcloudFolders']

const SECTION_ID = 'files'

const errorText = (error: unknown, fallback: string): string =>
  apiErrorMessage(error, error instanceof Error ? error.message : fallback)

function Breadcrumbs({ onOpen, path }: { onOpen: (path: string) => void; path: string }) {
  return (
    <nav class="nextcloud-folder-breadcrumbs" aria-label="Folder">
      {folderBreadcrumbs(path).map((crumb) =>
        crumb.path === path ? (
          <span key={crumb.path} aria-current="location">
            {crumb.name}
          </span>
        ) : (
          <span key={crumb.path}>
            <button type="button" class="nextcloud-folder-link" onClick={() => onOpen(crumb.path)}>
              {crumb.name}
            </button>{' '}
            /
          </span>
        ),
      )}
    </nav>
  )
}

function FolderBrowser({
  chosen,
  onCancel,
  onUse,
  saving,
}: {
  chosen: string | null
  onCancel: () => void
  onUse: (path: string) => void
  saving: boolean
}) {
  const [path, setPath] = useState(chosen ?? '/')
  const { data, error, isFetching } = useQuery({
    queryFn: () => fetchNextcloudFolders(path),
    queryKey: [...NEXTCLOUD_FOLDERS_KEY, path],
    refetchOnWindowFocus: false,
    retry: false,
  })
  return (
    <div class="nextcloud-folder-browser">
      <Breadcrumbs path={path} onOpen={setPath} />
      {!data && isFetching && <div class="loading">Loading...</div>}
      {error && (
        <p class="garmin-sync-message error" role="alert">
          {errorText(error, 'Failed to list the folders')}
        </p>
      )}
      {data?.folders.length === 0 && <p class="field-description">No folders in here.</p>}
      <ul class="nextcloud-folders">
        {path !== '/' && (
          <li>
            <button type="button" class="nextcloud-folder" onClick={() => setPath(parentFolder(path))}>
              ↑ Up to {folderLabel(parentFolder(path))}
            </button>
          </li>
        )}
        {data?.folders.map((folder) => (
          <li key={folder.path}>
            <button type="button" class="nextcloud-folder" onClick={() => setPath(folder.path)}>
              <span aria-hidden="true">📁</span> {folder.name}
            </button>
          </li>
        ))}
      </ul>
      <div class="garmin-button-row">
        <button
          type="button"
          class="connect-button"
          disabled={saving || !data || Boolean(error) || path === chosen}
          onClick={() => onUse(path)}
        >
          {saving ? 'Saving...' : 'Use this folder'}
        </button>
        <button type="button" class="connect-button disconnect-button" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

export function NextcloudFilesSection({ onSaved }: { onSaved: () => Promise<void> }) {
  const queryClient = useQueryClient()
  const [choosing, setChoosing] = useState(false)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })
  const { data, error, isLoading } = useQuery({
    queryFn: fetchNextcloudFilesFolder,
    queryKey: NEXTCLOUD_FILES_FOLDER_KEY,
  })

  useEffect(() => {
    if (window.location.hash !== `#${SECTION_ID}`) return
    document.getElementById(SECTION_ID)?.scrollIntoView({ block: 'start' })
  }, [])

  const saving = saveStatus.status === 'saving'

  const save = async (path: string | null) => {
    setSaveStatus({ status: 'saving' })
    try {
      queryClient.setQueryData(NEXTCLOUD_FILES_FOLDER_KEY, await updateNextcloudFilesFolder(path))
      setChoosing(false)
      await onSaved()
      setSaveStatus({ status: 'saved' })
    } catch (err) {
      setSaveStatus({ error: errorText(err, 'Failed to save'), status: 'error' })
    }
  }

  return (
    <section class="settings-section" id={SECTION_ID}>
      <div class="section-header-row">
        <h2>Activity files</h2>
        <SaveStatusIndicator state={saveStatus} />
      </div>
      <p class="section-description">
        FIT, GPX and TCX files in the folder you choose, and in the folders below it, are imported as
        activities. Nothing is changed in your Nextcloud. Each sync that finds new files shows in the{' '}
        <a href="/data-sources/import/activity_files">activity files import history</a>.
      </p>
      {isLoading && <div class="loading">Loading...</div>}
      {error && (
        <p class="garmin-sync-message error" role="alert">
          {errorText(error, 'Failed to load the folder')}
        </p>
      )}
      {data && (
        <p class="nextcloud-files-folder">
          {data.folder_path === null ? (
            'No folder is chosen, so no files are imported.'
          ) : (
            <>
              Importing from <strong>{folderLabel(data.folder_path)}</strong>
            </>
          )}
        </p>
      )}
      {data && choosing && (
        <FolderBrowser
          chosen={data.folder_path}
          saving={saving}
          onCancel={() => setChoosing(false)}
          onUse={(path) => void save(path)}
        />
      )}
      {data && !choosing && (
        <div class="garmin-button-row">
          <button type="button" class="connect-button" disabled={saving} onClick={() => setChoosing(true)}>
            Choose folder
          </button>
          {data.folder_path !== null && (
            <button
              type="button"
              class="connect-button disconnect-button"
              disabled={saving}
              onClick={() => void save(null)}
            >
              Stop importing
            </button>
          )}
        </div>
      )}
      <p class="field-description">
        Choosing a folder starts a sync. The activities already imported stay when you choose another or stop.
      </p>
    </section>
  )
}
