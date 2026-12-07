import type { FitnessScorecardShow } from '@aurboda/api-spec'

import { fitnessScorecardVisitorWarning } from '../EditableDashboard/visibleToVisitors'
import { type ConfigValues, withConfigValue } from './configValues'
import { VisibleToVisitorsField } from './VisibleToVisitorsField'

type SetConfigValues = (update: (prev: ConfigValues) => ConfigValues) => void

const showOptions: { label: string; value: FitnessScorecardShow }[] = [
  { label: 'The score', value: 'score' },
  { label: 'The score and areas', value: 'areas' },
  { label: 'The score, areas and tests', value: 'tests' },
]

export function FitnessScorecardConfigForm({
  configValues,
  setConfigValues,
  sharedBoard,
}: {
  configValues: ConfigValues
  setConfigValues: SetConfigValues
  sharedBoard: boolean
}) {
  const set = (key: string, value: unknown) => setConfigValues((prev) => withConfigValue(prev, key, value))
  const show = (configValues.show as FitnessScorecardShow | undefined) ?? 'areas'

  return (
    <div class="config-form">
      <div class="form-group">
        <label>Title</label>
        <input
          type="text"
          value={(configValues.title as string | undefined) ?? ''}
          onChange={(e) => {
            const value = (e.target as HTMLInputElement).value
            set('title', value.trim() ? value : undefined)
          }}
          placeholder="The scorecard's name"
        />
      </div>
      <div class="form-group">
        <label>Show</label>
        <select value={show} onChange={(e) => set('show', (e.target as HTMLSelectElement).value)}>
          {showOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {sharedBoard && (
        <VisibleToVisitorsField
          checked={configValues.visible_to_visitors === true}
          onChange={(checked) => set('visible_to_visitors', checked)}
          warning={fitnessScorecardVisitorWarning(show)}
        />
      )}
    </div>
  )
}
