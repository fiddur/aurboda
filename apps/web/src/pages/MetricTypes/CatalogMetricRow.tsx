import type { MetricCatalogEntry } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'

import { addCustomMetric, apiErrorMessage } from '../../state/api'
import { invalidateMetricDefinitions } from '../../utils/metricQueries'
import { catalogMetricBody } from './metricTypesView'

export function CatalogMetricRow({
  entry,
  buttonLabel,
  onAdded,
}: {
  entry: MetricCatalogEntry
  buttonLabel: string
  onAdded?: () => void
}) {
  const queryClient = useQueryClient()
  const addMutation = useMutation({
    mutationFn: () => addCustomMetric(catalogMetricBody(entry)),
    onSuccess: async () => {
      await invalidateMetricDefinitions(queryClient)
      onAdded?.()
    },
  })

  return (
    <div class="at-row at-catalog-row">
      <div class="at-catalog-info">
        <span class="at-catalog-title">
          <span class="at-display-name">{entry.display_name}</span>
          <span class="at-name-muted">{entry.unit}</span>
        </span>
        {addMutation.isError && (
          <span class="at-add-error" role="alert">
            {apiErrorMessage(addMutation.error, 'Failed to add the metric')}
          </span>
        )}
      </div>
      <div class="at-actions">
        <button
          type="button"
          class="at-add-save"
          aria-label={`${buttonLabel} ${entry.display_name}`}
          disabled={addMutation.isPending}
          onClick={() => addMutation.mutate()}
        >
          {addMutation.isPending ? 'Adding...' : buttonLabel}
        </button>
      </div>
    </div>
  )
}
