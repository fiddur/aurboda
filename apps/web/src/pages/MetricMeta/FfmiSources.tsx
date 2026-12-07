import { CHART_ALL_TIME_FALLBACK_DAYS, CHART_ALL_TIME_LOOKBACK_DAYS } from '@aurboda/api-spec'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { type SaveStatus, SaveStatusIndicator } from '../../components/SaveStatusIndicator'
import { fetchMetricTimeSeriesWithSource, fetchUserSettings, updateUserSettings } from '../../state/api'
import { auth } from '../../state/auth'
import { ffmiSourceOptions, isFfmiMetric, withSourceUsed } from './ffmiSourceOptions'

const BODY_COMPOSITION_METRICS = ['body_fat', 'lean_body_mass'] as const

function FfmiSources({ formatSourceLabel }: { formatSourceLabel: (source: string) => string }) {
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })
  const series = useQueries({
    queries: BODY_COMPOSITION_METRICS.map((metric) => ({
      queryFn: () => {
        const end = new Date()
        return fetchMetricTimeSeriesWithSource(
          metric,
          new Date(end.getTime() - CHART_ALL_TIME_FALLBACK_DAYS * 86400000),
          end,
        )
      },
      // The key of the metric page's "All time" query, which fetches the same days, so the two share a cache entry.
      queryKey: ['metric-with-source', metric, CHART_ALL_TIME_LOOKBACK_DAYS],
      staleTime: 5 * 60 * 1000,
    })),
  })
  const [status, setStatus] = useState<SaveStatus>({ status: 'idle' })

  if (!settings || series.some((q) => q.isLoading)) return null

  const ignored = settings.ffmi_ignored_sources ?? []
  const observed = series.flatMap((q) => (q.data ?? []).map((d) => d.source))
  const options = ffmiSourceOptions(observed, ignored)
  if (options.length === 0) return null

  const save = async (source: string, used: boolean) => {
    setStatus({ status: 'saving' })
    try {
      const result = await updateUserSettings({ ffmi_ignored_sources: withSourceUsed(ignored, source, used) })
      queryClient.setQueryData(['userSettings'], result)
      setStatus({ status: 'saved', time: new Date() })
    } catch (err) {
      setStatus({ error: err instanceof Error ? err.message : 'Failed to save', status: 'error' })
    }
  }

  return (
    <section class="metric-meta-section">
      <div class="metric-meta-section-header">
        <h2>Body composition sources</h2>
        <SaveStatusIndicator state={status} />
      </div>
      <div class="ffmi-sources">
        {options.map(({ source, used }) => (
          <label key={source} class="ffmi-source">
            <input
              type="checkbox"
              checked={used}
              disabled={status.status === 'saving'}
              onChange={(e) => void save(source, (e.target as HTMLInputElement).checked)}
            />
            <span>{formatSourceLabel(source)}</span>
          </label>
        ))}
      </div>
      <p class="ffmi-sources-hint">
        Body fat and lean body mass from the checked sources count toward the index; weight and height count
        from every source. Values update within five minutes.
      </p>
    </section>
  )
}

/** Shown only on the pages of the fat-free mass index metrics. */
export function FfmiSourcesSection({
  formatSourceLabel,
  metric,
}: {
  formatSourceLabel: (source: string) => string
  metric: string
}) {
  return isFfmiMetric(metric) ? <FfmiSources formatSourceLabel={formatSourceLabel} /> : null
}
