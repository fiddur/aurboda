import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'preact/hooks'

import { IconInput } from '../../components/IconInput'
import { SaveCancelRow } from '../../components/SaveCancelRow'
import { useSaveStatus } from '../../components/SaveStatusIndicator'
import { type ActivityTypeDefinition, apiErrorMessage, updateActivityTypeDefinition } from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { displayCategoryOptions } from '../../utils/displayCategories'
import { suggestEmoji } from '../../utils/emojiLookup'
import { changedSettings, parentTypeOptions, type TypeSettings } from './typeSettings'

export function SettingsSection({
  name,
  current,
  showOnTimeline,
  definitions,
  onUnsavedChange,
}: {
  name: string
  current: TypeSettings
  showOnTimeline: boolean
  definitions: ActivityTypeDefinition[]
  onUnsavedChange: (unsaved: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<Partial<TypeSettings>>({})
  const [saveStatus, setSaveStatus] = useSaveStatus(3000)
  const parents = useMemo(() => parentTypeOptions(definitions, name), [definitions, name])

  const shown = { ...current, ...draft }
  const changes = changedSettings(current, draft)
  const hasChanges = Object.keys(changes).length > 0
  useHeldPage(hasChanges)
  useEffect(() => onUnsavedChange(hasChanges), [hasChanges, onUnsavedChange])

  const set = (patch: Partial<TypeSettings>) => setDraft((prev) => ({ ...prev, ...patch }))

  const saveMutation = useMutation({
    mutationFn: () => updateActivityTypeDefinition(name, changes),
    onError: (err) => setSaveStatus({ error: apiErrorMessage(err, 'Failed to save'), status: 'error' }),
    onSuccess: () => {
      setSaveStatus({ status: 'saved' })
      queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] })
      queryClient.invalidateQueries({ queryKey: ['userSettings'] })
      queryClient.invalidateQueries({ queryKey: ['activity-sessions'] })
      setDraft({})
    },
  })

  const timelineToggleMutation = useMutation({
    mutationFn: () => updateActivityTypeDefinition(name, { show_on_timeline: !showOnTimeline }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['activityTypeDefinitions'] })
      const previous = queryClient.getQueryData<ActivityTypeDefinition[]>(['activityTypeDefinitions'])
      queryClient.setQueryData<ActivityTypeDefinition[]>(['activityTypeDefinitions'], (old) =>
        old?.map((t) => (t.name === name ? { ...t, show_on_timeline: !showOnTimeline } : t)),
      )
      return { previous }
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(['activityTypeDefinitions'], context.previous)
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] })
    },
  })

  return (
    <section class="activity-type-meta-section">
      <h2>Settings</h2>
      <div class="activity-type-meta-settings-grid">
        <label>
          <span class="activity-type-meta-field-label">Display Name</span>
          <input
            type="text"
            class="activity-type-meta-text-input"
            value={shown.display_name}
            onInput={(e) => set({ display_name: (e.target as HTMLInputElement).value })}
          />
        </label>
        <label>
          <span class="activity-type-meta-field-label">Icon</span>
          <div class="activity-type-meta-icon-row">
            <IconInput
              value={shown.icon}
              onChange={(icon) => set({ icon })}
              suggestedEmoji={suggestEmoji(name)}
              previewClass="activity-type-meta-icon-preview"
            />
          </div>
        </label>
        <label>
          <span class="activity-type-meta-field-label">Color</span>
          <span class="activity-type-meta-color-row">
            <input
              type="color"
              value={shown.color}
              onInput={(e) => set({ color: (e.target as HTMLInputElement).value })}
            />
            <code>{shown.color}</code>
          </span>
        </label>
        <label>
          <span class="activity-type-meta-field-label">Category</span>
          <select
            class="activity-type-meta-text-input"
            value={shown.display_category}
            onChange={(e) => set({ display_category: (e.target as HTMLSelectElement).value })}
          >
            {displayCategoryOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span class="activity-type-meta-field-label">Parent type</span>
          <select
            class="activity-type-meta-text-input"
            value={shown.parent_type ?? ''}
            onChange={(e) => set({ parent_type: (e.target as HTMLSelectElement).value || null })}
          >
            <option value="">None</option>
            {parents.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <span class="activity-type-meta-field-hint">Its sessions are listed on the parent's page too.</span>
        </label>
      </div>
      <label class="activity-type-meta-timeline-toggle">
        <input
          type="checkbox"
          checked={showOnTimeline}
          onChange={() => timelineToggleMutation.mutate()}
          disabled={timelineToggleMutation.isPending}
        />
        <span>Show on timeline</span>
      </label>
      {hasChanges && (
        <SaveCancelRow
          onSave={() => {
            setSaveStatus({ status: 'saving' })
            saveMutation.mutate()
          }}
          onCancel={() => setDraft({})}
          isPending={saveMutation.isPending}
          saveStatus={saveStatus}
          saveStatusVariant="compact"
        />
      )}
    </section>
  )
}
