import type { AddCustomMetricBody, MetricCatalogEntry, MetricListEntry } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { addCustomMetric, apiErrorMessage } from '../../state/api'
import { METRIC_BETTER_OPTIONS, METRIC_KIND_OPTIONS } from '../../utils/metric-kind'
import { invalidateMetricDefinitions, metricCatalogQuery, metricListQuery } from '../../utils/metricQueries'
import { CatalogMetricRow } from './CatalogMetricRow'
import {
  EMPTY_METRIC_FORM,
  formMetricName,
  type MetricForm,
  metricFormResult,
  metricSuggestions,
  redefineForm,
} from './metricTypesView'

function Suggestions({
  metrics,
  catalogEntries,
  form,
  onAdded,
}: {
  metrics: MetricListEntry[]
  catalogEntries: MetricCatalogEntry[]
  form: MetricForm
  onAdded: () => void
}) {
  const { catalog, existing } = metricSuggestions(metrics, catalogEntries, form)
  return (
    <>
      {existing.length > 0 && (
        <div class="at-suggestions">
          <h3 class="at-suggestions-heading">Metrics there are already</h3>
          {existing.map((metric) => (
            <div key={metric.name} class="at-row">
              <div class="at-info mt-info">
                <a href={`/metric/${encodeURIComponent(metric.name)}`} class="at-display-name">
                  {metric.display_name}
                </a>
                <span class="at-name-muted">{metric.unit}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      {catalog.length > 0 && (
        <div class="at-suggestions">
          <h3 class="at-suggestions-heading">Built-in metrics that match</h3>
          {catalog.map((entry) => (
            <CatalogMetricRow key={entry.name} entry={entry} buttonLabel="Add built-in" onAdded={onAdded} />
          ))}
        </div>
      )}
    </>
  )
}

export function AddMetricForm({
  redefine,
  onAdded,
  onCancel,
}: {
  /** The metric with stored values and no definition to fill the form in for. */
  redefine?: string
  onAdded: () => void
  onCancel: () => void
}) {
  const queryClient = useQueryClient()
  const metrics = useQuery(metricListQuery).data?.metrics ?? []
  const catalogEntries = useQuery(metricCatalogQuery).data?.entries ?? []
  const [form, setForm] = useState<MetricForm>(() =>
    redefine ? redefineForm(redefine, metrics) : EMPTY_METRIC_FORM,
  )
  const set = (changes: Partial<MetricForm>) => setForm((old) => ({ ...old, ...changes }))

  const addMutation = useMutation({
    mutationFn: (body: AddCustomMetricBody) => addCustomMetric(body),
    onSuccess: async () => {
      await invalidateMetricDefinitions(queryClient)
      onAdded()
    },
  })

  const result = metricFormResult(form)
  const problem = 'problem' in result ? result.problem : null

  return (
    <form
      class="at-add-form"
      onSubmit={(e) => {
        e.preventDefault()
        if ('body' in result) addMutation.mutate(result.body)
      }}
    >
      <div class="at-add-fields">
        <label>
          <span class="at-add-label">Display Name</span>
          <input
            type="text"
            value={form.displayName}
            onInput={(e) => set({ displayName: e.currentTarget.value })}
            placeholder="e.g. Caffeine"
            class="at-add-input"
            autoFocus
          />
        </label>
        <label>
          <span class="at-add-label">Identifier (snake_case)</span>
          <input
            type="text"
            value={formMetricName(form)}
            onInput={(e) => set({ name: e.currentTarget.value })}
            placeholder="e.g. caffeine"
            class="at-add-input"
          />
        </label>
        <label>
          <span class="at-add-label">Unit</span>
          <input
            type="text"
            value={form.unit}
            onInput={(e) => set({ unit: e.currentTarget.value })}
            placeholder="e.g. kg, mg, count"
            class="at-add-input"
          />
        </label>
      </div>
      <div class="at-add-fields">
        <label>
          <span class="at-add-label">Kind</span>
          <select
            value={form.aggregation}
            onChange={(e) => set({ aggregation: e.currentTarget.value as MetricForm['aggregation'] })}
            class="at-add-input"
          >
            {METRIC_KIND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span class="at-add-label">Trend</span>
          <select
            value={form.better}
            onChange={(e) => set({ better: e.currentTarget.value as MetricForm['better'] })}
            class="at-add-input"
          >
            {METRIC_BETTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span class="at-add-label">Lowest value (optional)</span>
          <input
            type="number"
            step="any"
            value={form.min}
            onInput={(e) => set({ min: e.currentTarget.value })}
            class="at-add-input"
          />
        </label>
        <label>
          <span class="at-add-label">Highest value (optional)</span>
          <input
            type="number"
            step="any"
            value={form.max}
            onInput={(e) => set({ max: e.currentTarget.value })}
            class="at-add-input"
          />
        </label>
      </div>
      <Suggestions metrics={metrics} catalogEntries={catalogEntries} form={form} onAdded={onAdded} />
      {problem && <p class="at-add-error">{problem}</p>}
      {addMutation.isError && (
        <p class="at-add-error" role="alert">
          {apiErrorMessage(addMutation.error, 'Failed to add the metric')}
        </p>
      )}
      <div class="at-add-actions">
        <button type="submit" class="at-add-save" disabled={!('body' in result) || addMutation.isPending}>
          {addMutation.isPending ? 'Adding...' : 'Add'}
        </button>
        <button type="button" class="at-add-cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
