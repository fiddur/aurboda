import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import type { UpdateSettingsInput } from '../state/api'

import { fetchUserSettings, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'
import { searchIndexingSwitches } from './searchIndexing'
import { SettingsSection } from './SettingsSection'

/** One switch per kind of public page that search engines may index. */
export function SearchIndexingSettings() {
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({
    enabled: !!auth.value.token,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })

  const save = useMutation({
    mutationFn: (params: UpdateSettingsInput) => updateUserSettings(params),
    onError: (err) =>
      setSaveStatus({ error: err instanceof Error ? err.message : 'Failed to save', status: 'error' }),
    onMutate: () => setSaveStatus({ status: 'saving' }),
    onSuccess: (result) => {
      queryClient.setQueryData(['userSettings'], result)
      setSaveStatus({ status: 'saved', time: new Date() })
    },
    // One save at a time, so the last answer stored is the newest state of all six switches.
    scope: { id: 'search-indexing' },
  })

  if (!settings) return null

  return (
    <SettingsSection
      id="search"
      title="Search engines and AI"
      description="Public is not the same as findable. Nothing you share is offered to search engines or AI crawlers unless you turn it on here, one kind at a time. A switch covers everything public of that kind, now and later. Unlisted and followers-only items are never included."
      headerExtra={<SaveStatusIndicator state={saveStatus} />}
    >
      {searchIndexingSwitches(settings.search_indexing).map(({ hint, kind, label, on }) => (
        <div class="form-field" key={kind}>
          <label class="checkbox-field">
            <input
              type="checkbox"
              checked={on}
              onChange={(e) =>
                save.mutate({ search_indexing: { [kind]: (e.target as HTMLInputElement).checked } })
              }
            />
            <span>{label}</span>
          </label>
          <p class="field-description">{hint}</p>
        </div>
      ))}
      <p class="field-description">
        Turning a switch off asks them to drop the pages. Search engines take days or weeks to do that, and a
        copy someone already took stays taken.
      </p>
    </SettingsSection>
  )
}
