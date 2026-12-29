import type { DashboardConfig, DashboardPreset } from '@aurboda/api-spec'

import { dashboardPresetConfigs } from '@aurboda/api-spec'
import { useMutation } from '@tanstack/react-query'
import { useRef } from 'preact/hooks'

import { PRESET_OPTIONS } from '../pages/Dashboards/presets'
import { apiErrorMessage, fetchDashboard } from '../state/api'
import './DashboardStarterStrip.css'

const starterConfig = async (preset: Exclude<DashboardPreset, 'blank'>): Promise<DashboardConfig> =>
  preset === 'home' ? fetchDashboard() : dashboardPresetConfigs[preset].config

export function DashboardStarterStrip({
  onBlank,
  onStart,
}: {
  onBlank: () => void
  onStart: (config: DashboardConfig) => void
}) {
  const start = useMutation({ mutationFn: starterConfig })
  const latestOnStart = useRef(onStart)
  latestOnStart.current = onStart

  const choose = (preset: DashboardPreset) => {
    if (preset === 'blank') return onBlank()
    // As a callback of this call it is dropped once the strip is gone, so a late answer cannot replace
    // a section added meanwhile.
    start.mutate(preset, { onSuccess: (config) => latestOnStart.current(config) })
  }

  return (
    <div class="dashboard-starter-strip" role="group" aria-label="Start from">
      <span class="dashboard-starter-label">Start from</span>
      {PRESET_OPTIONS.map(({ label, value }) => (
        <button
          key={value}
          type="button"
          class="btn-secondary"
          disabled={value !== 'blank' && start.isPending}
          onClick={() => choose(value)}
        >
          {label}
        </button>
      ))}
      {start.isError && (
        <p class="dashboard-starter-error" role="alert">
          {apiErrorMessage(start.error, 'Could not load it. Please try again.')}
        </p>
      )}
    </div>
  )
}
