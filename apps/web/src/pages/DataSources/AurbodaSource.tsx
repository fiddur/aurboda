import type { EnergySource } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { absoluteApiUrl } from '../../components/activitywatch-install'
import { CustomMetricsSettings } from '../../components/CustomMetricsSettings'
import { API_URL } from '../../config'
import { fetchMetricTimeSeries, fetchUserSettings, updateUserSettings } from '../../state/api'
import { auth } from '../../state/auth'
import {
  energySourceLabels,
  energySourceOrder,
  invalidateAfterEnergySourceChange,
  isEnergySource,
} from './energySource'
import { type SaveStatus, SaveStatusIndicator } from './shared'
import './style.css'

const DATA_TYPES = ['Custom metrics', 'Manual data entry', 'Notes', 'Calories (computed)']

function CalorieEstimationStatus({
  hasBirthDate,
  hasSex,
  hasVo2Max,
}: {
  hasBirthDate: boolean
  hasSex: boolean
  hasVo2Max: boolean
}) {
  if (!hasSex) {
    return (
      <div class="status-banner not-connected">
        <span class="status-dot not-connected" />
        Calorie estimation is disabled — set your biological sex in <a href="/settings">Settings</a> to enable
        it.
      </div>
    )
  }
  if (!hasBirthDate) {
    return (
      <div class="status-banner not-connected">
        <span class="status-dot not-connected" />
        Birth date is required for calorie estimation — set it in <a href="/settings">Settings</a>.
      </div>
    )
  }
  if (!hasVo2Max) {
    return (
      <div class="status-banner not-connected">
        <span class="status-dot not-connected" />
        No VO2 max data found — using age/sex-based population averages for calorie estimation. Sync VO2 max
        from a fitness watch via Health Connect for more accurate results.
      </div>
    )
  }
  return (
    <div class="status-banner connected">
      <span class="status-dot connected" />
      Calorie estimation is active with measured VO2 max data.
    </div>
  )
}

function EnergySourceField({ current }: { current: EnergySource }) {
  const queryClient = useQueryClient()
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })
  const [saving, setSaving] = useState<EnergySource | null>(null)

  const save = async (next: string) => {
    if (!isEnergySource(next) || next === current) return
    setSaving(next)
    setSaveStatus({ status: 'saving' })
    try {
      const result = await updateUserSettings({ energy_source: next === 'aurboda' ? null : next })
      await invalidateAfterEnergySourceChange(queryClient, result)
      setSaveStatus({ status: 'saved' })
    } catch (err) {
      setSaveStatus({ error: err instanceof Error ? err.message : 'Failed to save', status: 'error' })
    } finally {
      setSaving(null)
    }
  }

  return (
    <div class="form-field">
      <div class="section-header-row">
        <label for="energy-source">Calories from</label>
        <SaveStatusIndicator state={saveStatus} />
      </div>
      <select
        id="energy-source"
        value={saving ?? current}
        onChange={(e) => void save((e.target as HTMLSelectElement).value)}
      >
        {energySourceOrder.map((source) => (
          <option key={source} value={source}>
            {energySourceLabels[source]}
          </option>
        ))}
      </select>
      <p class="field-description">
        A provider shows its own daily totals everywhere calories are shown; training load and each workout’s
        calories keep Aurboda’s calculation.
      </p>
    </div>
  )
}

export function AurbodaSource() {
  const isLoggedIn = auth.value.token

  const { data: userSettings } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  // Check if VO2 max data exists (look back 90 days, matching calorie computation service)
  const { data: vo2MaxData } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: () => {
      const lookbackStart = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
      return fetchMetricTimeSeries('vo2_max', lookbackStart, new Date())
    },
    queryKey: ['vo2max_check'],
    staleTime: 5 * 60 * 1000,
  })

  const hasVo2Max = (vo2MaxData?.length ?? 0) > 0
  const hasSex = !!userSettings?.sex
  const hasBirthDate = !!userSettings?.birth_date

  if (!isLoggedIn) {
    return (
      <div class="page page--full data-sources-page">
        <p>Please log in to view data source settings.</p>
      </div>
    )
  }

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Aurboda (Web / API / MCP)</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          The Aurboda web app, REST API, and MCP tools are always available as a data source. You can manually
          record custom metrics, set goals, and annotate your data with notes. This is the native data entry
          layer — everything you add through the web UI, API calls, or AI assistant interactions lives here.
        </p>

        <div class="data-types-section">
          <h2>Data provided</h2>
          <div class="data-types-list">
            {DATA_TYPES.map((dt) => (
              <span key={dt} class="data-type-badge">
                {dt}
              </span>
            ))}
          </div>
        </div>

        <div class="status-banner connected">
          <span class="status-dot connected" /> Always available — no setup required
        </div>
      </div>

      <section class="settings-section" id="ai-assistant">
        <h2>Connect an AI assistant</h2>
        <p class="section-description">
          Claude and other AI assistants that speak MCP can query and add to your data. In Claude, add a
          custom connector with this URL. The first time, you sign in to Aurboda and choose whether it may
          change your data or only read it. Then ask it something like “did I sleep better on days I ran?”
        </p>
        <input
          class="token-display mcp-url"
          type="text"
          readOnly
          aria-label="MCP server URL"
          value={new URL('/mcp', absoluteApiUrl(API_URL, window.location.origin)).href}
          onClick={(e) => (e.target as HTMLInputElement).select()}
        />
        <p class="section-description">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/mcp-server.md#authentication"
            target="_blank"
            rel="noopener noreferrer"
          >
            More on connecting MCP clients
          </a>
        </p>
      </section>

      <section class="settings-section">
        <h2>Calorie Estimation</h2>
        <p class="section-description">
          Aurboda computes per-minute active calorie burn from heart rate data using a metabolic formula. This
          applies to all HR data — sleep, exercise, and continuous monitoring.
        </p>
        <CalorieEstimationStatus hasBirthDate={hasBirthDate} hasSex={hasSex} hasVo2Max={hasVo2Max} />
        <EnergySourceField current={userSettings?.energy_source ?? 'aurboda'} />
      </section>

      <CustomMetricsSettings />
    </div>
  )
}
