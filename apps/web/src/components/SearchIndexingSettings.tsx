import type { SearchIndexing, UserSettingsResponse } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'preact/hooks'

import { fetchUserSettings, requestErrorMessage, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'
import { afterSave, type SaveOutcome, searchIndexingSwitches } from './searchIndexing'
import { SettingsSection } from './SettingsSection'

const SETTINGS_KEY = ['userSettings']
const MUTATION_KEY = ['searchIndexing']

export function SearchIndexingSettings() {
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({
    enabled: !!auth.value.token,
    queryFn: fetchUserSettings,
    queryKey: SETTINGS_KEY,
  })
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })
  const failedSinceFlip = useRef(false)

  const settle = (outcome: SaveOutcome, result?: UserSettingsResponse) => {
    const next = afterSave(outcome, {
      failedSinceFlip: failedSinceFlip.current,
      now: new Date(),
      queued: queryClient.isMutating({ mutationKey: MUTATION_KEY }) > 1,
    })
    failedSinceFlip.current = next.failedSinceFlip
    if (next.store && result) queryClient.setQueryData(SETTINGS_KEY, result)
    if (next.status) setSaveStatus(next.status)
    if (next.refetch) void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY })
  }

  const save = useMutation({
    mutationFn: (switches: Partial<SearchIndexing>) => updateUserSettings({ search_indexing: switches }),
    onError: (err) => settle({ error: requestErrorMessage(err, 'Failed to save'), ok: false }),
    onSuccess: (result) => settle({ ok: true }, result),
    mutationKey: MUTATION_KEY,
    // One save at a time, so the last answer stored is the newest state of all six switches.
    scope: { id: 'search-indexing' },
  })

  const flip = (switches: Partial<SearchIndexing>) => {
    failedSinceFlip.current = false
    setSaveStatus({ status: 'saving' })
    queryClient.setQueryData<UserSettingsResponse>(SETTINGS_KEY, (current) =>
      current ? { ...current, search_indexing: { ...current.search_indexing, ...switches } } : current,
    )
    save.mutate(switches)
  }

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
              onChange={(e) => flip({ [kind]: (e.target as HTMLInputElement).checked })}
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
