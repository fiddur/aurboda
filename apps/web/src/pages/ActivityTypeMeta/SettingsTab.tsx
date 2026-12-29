import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import type { TypeSettings } from './typeSettings'

import { activityTypeHref, activityTypeTab } from '../../components/activity-type-tab'
import { mayLeave, setLeaveGuard } from '../../leaveGuard'
import { type ActivityTypeDefinition, mergeActivityTypeApi, renameActivityType } from '../../state/api'
import { BuiltInMatchSection } from './BuiltInMatchSection'
import { DataSchemaSection } from './DataSchemaSection'
import { SettingsSection } from './SettingsSection'
import { TimersSection } from './TimersSection'

function RenameSection({ name }: { name: string }) {
  const queryClient = useQueryClient()
  const { query, route } = useLocation()
  const [showRename, setShowRename] = useState(false)
  const [newName, setNewName] = useState(name)
  const [error, setError] = useState('')

  const renameMutation = useMutation({
    mutationFn: () => renameActivityType(name, newName),
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error
      setError(msg ?? 'Rename failed')
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] })
      queryClient.invalidateQueries({ queryKey: ['activity-sessions'] })
      route(activityTypeHref(newName, { embed: query.embed, tab: 'settings' }))
      alert(
        `Renamed to "${newName}"` +
          (result.activities_updated ? ` (${result.activities_updated} activities updated)` : ''),
      )
    },
  })

  const valid = /^[a-z][a-z0-9_]*$/.test(newName) && newName !== name

  if (!showRename) {
    return (
      <section class="activity-type-meta-section">
        <h2>Rename</h2>
        <p class="activity-type-meta-merge-desc">
          Change the snake_case identifier for this activity type. All activities and deduction rules will be
          updated.
        </p>
        <button type="button" class="btn-secondary" onClick={() => setShowRename(true)}>
          Rename...
        </button>
      </section>
    )
  }

  return (
    <section class="activity-type-meta-section">
      <h2>Rename</h2>
      <div class="activity-type-meta-merge-form">
        <label>
          <span class="activity-type-meta-field-label">
            Current: <code>{name}</code>
          </span>
          <input
            type="text"
            value={newName}
            onInput={(e) => {
              setNewName((e.target as HTMLInputElement).value)
              setError('')
            }}
            placeholder="new_snake_name"
          />
        </label>
        {error && <p class="error">{error}</p>}
        <div class="activity-type-meta-merge-actions">
          <button
            type="button"
            class="btn-primary"
            disabled={!valid || renameMutation.isPending}
            onClick={() => mayLeave() && renameMutation.mutate()}
          >
            {renameMutation.isPending ? 'Renaming...' : 'Rename'}
          </button>
          <button type="button" class="btn-secondary" onClick={() => setShowRename(false)}>
            Cancel
          </button>
        </div>
      </div>
    </section>
  )
}

function MergeActivityTypeSection({
  name,
  definitions,
}: {
  name: string
  definitions: ActivityTypeDefinition[]
}) {
  const queryClient = useQueryClient()
  const { query, route } = useLocation()
  const [showMerge, setShowMerge] = useState(false)
  const [target, setTarget] = useState('')
  const [confirmText, setConfirmText] = useState('')

  const mergeMutation = useMutation({
    mutationFn: () => mergeActivityTypeApi(name, target),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] })
      queryClient.invalidateQueries({ queryKey: ['activity-sessions'] })
      route(activityTypeHref(target, { embed: query.embed, tab: 'settings' }))
      alert(
        `Merged ${result.activities_reassigned ?? 0} activities into "${target}"` +
          (result.deduction_rules_updated
            ? ` (${result.deduction_rules_updated} deduction rules updated)`
            : ''),
      )
    },
  })

  const options = definitions
    .filter((d) => d.name !== name)
    .map((d) => ({ label: d.display_name, value: d.name }))
    .sort((a, b) => a.label.localeCompare(b.label))

  if (!showMerge) {
    return (
      <section class="activity-type-meta-section">
        <h2>Merge</h2>
        <p class="activity-type-meta-merge-desc">
          Merge all activities from this custom type into another type, then delete this definition.
        </p>
        <button type="button" class="btn-secondary" onClick={() => setShowMerge(true)}>
          Merge into...
        </button>
      </section>
    )
  }

  const ready = target && confirmText === name

  return (
    <section class="activity-type-meta-section">
      <h2>Merge</h2>
      <div class="activity-type-meta-merge-form">
        <label>
          <span class="activity-type-meta-field-label">Target activity type</span>
          <select value={target} onChange={(e) => setTarget((e.target as HTMLSelectElement).value)}>
            <option value="">Select target...</option>
            {options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        {target && (
          <label>
            <span class="activity-type-meta-field-label">
              Type <code>{name}</code> to confirm
            </span>
            <input
              type="text"
              value={confirmText}
              onInput={(e) => setConfirmText((e.target as HTMLInputElement).value)}
              placeholder={name}
            />
          </label>
        )}
        <div class="activity-type-meta-merge-actions">
          <button
            type="button"
            class="btn-danger"
            disabled={!ready || mergeMutation.isPending}
            onClick={() => mayLeave() && mergeMutation.mutate()}
          >
            {mergeMutation.isPending ? 'Merging...' : `Merge into ${target}`}
          </button>
          <button type="button" class="btn-secondary" onClick={() => setShowMerge(false)}>
            Cancel
          </button>
        </div>
        {mergeMutation.error && <p class="error">Merge failed. Please try again.</p>}
      </div>
    </section>
  )
}

const useUnsavedGuard = (unsaved: boolean) => {
  useEffect(() => {
    if (!unsaved) return
    setLeaveGuard({
      allow: (path, search) =>
        path === window.location.pathname &&
        activityTypeTab(Object.fromEntries(new URLSearchParams(search))) === 'settings',
      message: 'Leave without saving your changes?',
      unsaved: () => true,
    })
    return () => setLeaveGuard(undefined)
  }, [unsaved])
}

/** Everything that configures the type: its settings, timers, data schema, rename and merge. */
export function SettingsTab({
  name,
  settings,
  typeDef,
  definitions,
}: {
  name: string
  settings: TypeSettings
  typeDef: ActivityTypeDefinition | undefined
  definitions: ActivityTypeDefinition[] | undefined
}) {
  const [settingsUnsaved, setSettingsUnsaved] = useState(false)
  const [schemaUnsaved, setSchemaUnsaved] = useState(false)
  const [timerOpen, setTimerOpen] = useState(false)
  useUnsavedGuard(settingsUnsaved || schemaUnsaved || timerOpen)

  return (
    <>
      <SettingsSection
        name={name}
        current={settings}
        showOnTimeline={typeDef?.show_on_timeline ?? true}
        definitions={definitions ?? []}
        onUnsavedChange={setSettingsUnsaved}
      />

      {typeDef && <TimersSection name={name} typeDef={typeDef} onEditingChange={setTimerOpen} />}

      {typeDef && <BuiltInMatchSection typeDef={typeDef} />}

      <DataSchemaSection name={name} dataSchema={typeDef?.data_schema} onUnsavedChange={setSchemaUnsaved} />

      {typeDef && !typeDef.is_builtin && (
        <>
          <RenameSection name={name} />
          {definitions && <MergeActivityTypeSection name={name} definitions={definitions} />}
        </>
      )}
    </>
  )
}
