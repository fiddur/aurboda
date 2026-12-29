import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'

import { apiErrorMessage, fetchMetricTimeSeriesWithSource, updateMeasurement } from '../../state/api'
import { measurementHref, metricMeasurementsHref } from '../../utils/measurement'
import { invalidateMeasurements } from '../../utils/metricQueries'
import { EntityActions } from './EntityActions'
import { MetricDetail } from './MetricDetail'
import {
  draftChanges,
  isRecalculated,
  type MetricDraft,
  metricDraftOf,
  type MetricEditing,
  metricEditing,
  type MetricEntity,
  parseMetricEntityId,
  pointOfEntity,
} from './metricEntity'
import { NotesSection } from './NotesSection'

export const MetricContent = ({ entityId }: { entityId: string }) => {
  const entity = parseMetricEntityId(entityId)
  if (!entity) return <p class="error">Invalid metric reference</p>
  return <MetricEntityContent key={entityId} entityId={entityId} entity={entity} />
}

const editableNote = (metric: string, source: string): string | undefined => {
  if (isRecalculated(metric)) {
    return 'Aurboda calculates calories from your heart rate, and may replace your value when it does so again.'
  }
  return source === 'aurboda' ? undefined : 'Saving stores your own value in its place.'
}

const EditingNote = ({
  editing,
  isEditing,
  metric,
  source,
}: {
  editing: MetricEditing
  isEditing: boolean
  metric: string
  source: string
}) => {
  if (typeof editing === 'object') {
    return (
      <p class="metric-entity-note">
        This value comes from {editing.label}. <a href={editing.path}>Change it there.</a>
      </p>
    )
  }
  const note = {
    calculated: 'Calculated by Aurboda.',
    editable: isEditing ? editableNote(metric, source) : undefined,
    only_deletable: 'This is counted per day, so a synced value cannot be changed. You can delete it.',
  }[editing]
  return note ? <p class="metric-entity-note">{note}</p> : null
}

const MetricEntityContent = ({ entityId, entity }: { entityId: string; entity: MetricEntity }) => {
  const { metric } = entity
  const time = new Date(entity.time)
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const [draft, setDraft] = useState<MetricDraft | null>(null)

  const pointQuery = useQuery({
    queryFn: async () => {
      const around = (ms: number) => new Date(time.getTime() + ms)
      return pointOfEntity(await fetchMetricTimeSeriesWithSource(metric, around(-500), around(500)), entity)
    },
    queryKey: ['metric-point', entityId],
    staleTime: 60_000,
  })
  const point = pointQuery.data
  const editing = metricEditing(metric, point?.source ?? '')

  const saveMutation = useMutation({
    mutationFn: async (edited: MetricDraft): Promise<string | undefined> => {
      if (!point) return undefined
      const result = draftChanges(point, edited)
      if ('problem' in result) throw new Error(result.problem)
      if (!result.changes) return undefined
      const key = { source: point.source, time: entity.time }
      return (await updateMeasurement(metric, key, result.changes)).id ?? entityId
    },
    onSuccess: (newId) => {
      setDraft(null)
      if (newId === undefined) return
      if (newId !== entityId) route(measurementHref(newId), true)
      void invalidateMeasurements(queryClient)
    },
  })

  if (pointQuery.data === null) {
    return (
      <>
        <MetricDetail entity={entity} point={null} />
        <p class="metric-entity-note">
          There is no such measurement: it may have been deleted or changed.{' '}
          <a href={metricMeasurementsHref(metric, time)}>See the measurements there are</a>
        </p>
      </>
    )
  }

  return (
    <>
      {point && (editing === 'editable' || editing === 'only_deletable') && (
        <EntityActions
          entityType="metric"
          entityId={`${entity.time}|${metric}|${point.source}`}
          isDeleted={false}
          confirmDelete="Delete this measurement? It cannot be restored."
          onMutationSuccess={() => {
            route(metricMeasurementsHref(metric, time), true)
            void invalidateMeasurements(queryClient)
          }}
          canEdit={editing === 'editable'}
          isMerged={false}
          isEditing={draft !== null}
          onStartEditing={() => {
            saveMutation.reset()
            setDraft(metricDraftOf(point))
          }}
          onCancelEditing={() => {
            saveMutation.reset()
            setDraft(null)
          }}
          onSave={() => draft && saveMutation.mutate(draft)}
          isSaving={saveMutation.isPending}
        />
      )}
      {saveMutation.isError && (
        <p class="error" role="alert">
          {apiErrorMessage(saveMutation.error, saveMutation.error.message)}
        </p>
      )}
      {pointQuery.isError && (
        <p class="error" role="alert">
          {apiErrorMessage(pointQuery.error, 'Failed to load the measurement')}
        </p>
      )}
      <MetricDetail
        entity={entity}
        point={point}
        failed={pointQuery.isError}
        draft={draft}
        onDraftChange={setDraft}
      />
      {point && (
        <EditingNote editing={editing} isEditing={draft !== null} metric={metric} source={point.source} />
      )}
      <p class="metric-entity-note">
        <a href={metricMeasurementsHref(metric, time, { toTheMinute: true })}>
          Other measurements around this time
        </a>
      </p>
      <NotesSection entityType="metric" entityId={entityId} />
    </>
  )
}
