import { ACTIVITY_TIMER_MAX_TYPES } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'

import { fetchActivityTypeCatalog, fetchActivityTypeDefinitions } from '../../state/api'
import { toDisplayName } from '../../utils/displayName'
import { definitionOrCatalogEntry } from '../activityTypeCatalog'
import { ActivityTypePicker } from '../ActivityTypePicker'
import { IconPreview } from '../IconPreview'
import { type ConfigValues, withConfigValue } from './configValues'
import './ActivityTimerConfigForm.css'

type SetConfigValues = (update: (prev: ConfigValues) => ConfigValues) => void

/** A new list of types: one tap only ever applies to the list it was chosen for. */
const withTypes = (config: ConfigValues, types: string[]): ConfigValues => ({
  ...withConfigValue(config, 'single_tap', undefined),
  activity_types: types,
})

export function ActivityTimerConfigForm({
  configValues,
  setConfigValues,
}: {
  configValues: ConfigValues
  setConfigValues: SetConfigValues
}) {
  const { data: defs = [] } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 30 * 60 * 1000,
  })
  const { data: catalog = [] } = useQuery({
    queryFn: fetchActivityTypeCatalog,
    queryKey: ['activityTypeCatalog'],
    select: (result) => result.entries,
    staleTime: 30 * 60 * 1000,
  })
  const types = (configValues.activity_types as string[] | undefined) ?? []
  const set = (key: string, value: unknown) => setConfigValues((prev) => withConfigValue(prev, key, value))
  const setTypes = (next: string[]) => setConfigValues((prev) => withTypes(prev, next))
  const typeOf = (name: string) => definitionOrCatalogEntry(name, defs, catalog)
  const nameOf = (name: string) => typeOf(name)?.display_name || toDisplayName(name)

  return (
    <div class="config-form">
      <div class="form-group">
        <label>Activity types</label>
        {types.length > 0 && (
          <ol class="activity-timer-form-types">
            {types.map((type, i) => {
              const icon = typeOf(type)?.icon
              return (
                <li key={type}>
                  {icon && <IconPreview icon={icon} size={18} />}
                  <span class="activity-timer-form-type-name">{nameOf(type)}</span>
                  {i > 0 && (
                    <button
                      type="button"
                      title={`Move ${nameOf(type)} up`}
                      aria-label={`Move ${nameOf(type)} up`}
                      onClick={() =>
                        setTypes([...types.slice(0, i - 1), type, types[i - 1], ...types.slice(i + 1)])
                      }
                    >
                      ↑
                    </button>
                  )}
                  <button
                    type="button"
                    title={`Remove ${nameOf(type)}`}
                    aria-label={`Remove ${nameOf(type)}`}
                    onClick={() => setTypes(types.filter((t) => t !== type))}
                  >
                    ×
                  </button>
                </li>
              )
            })}
          </ol>
        )}
        {types.length < ACTIVITY_TIMER_MAX_TYPES && (
          <ActivityTypePicker
            value=""
            includeCatalog
            onChange={(type) => {
              if (type && !types.includes(type)) setTypes([...types, type])
            }}
            placeholder="Add an activity type"
          />
        )}
        <p class="activity-timer-form-hint">
          Up to {ACTIVITY_TIMER_MAX_TYPES}. Starting one stops any other timer running on this card.
        </p>
      </div>
      {types.length === 1 && (
        <div class="form-group">
          <label>
            <input
              type="checkbox"
              checked={configValues.single_tap === true}
              onChange={(e) => set('single_tap', (e.target as HTMLInputElement).checked)}
            />{' '}
            Log with one tap
          </label>
          <p class="activity-timer-form-hint">Each tap logs a moment instead of running a timer.</p>
        </div>
      )}
      <div class="form-group">
        <label>
          <input
            type="checkbox"
            checked={configValues.open_after_stop === true}
            onChange={(e) => set('open_after_stop', (e.target as HTMLInputElement).checked)}
          />{' '}
          Open the activity after stopping
        </label>
      </div>
    </div>
  )
}
