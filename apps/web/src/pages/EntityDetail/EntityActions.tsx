import type { ComponentChildren } from 'preact'

import { useMutation } from '@tanstack/react-query'

import { ConfirmButton } from '../../components/ConfirmButton'
import {
  apiErrorMessage,
  deleteMetricPoint,
  restoreActivity,
  restoreProductivity,
  softDeleteActivity,
  softDeleteProductivity,
} from '../../state/api'
import { parseMetricEntityId } from './metricEntity'

export type EntityType = 'activity' | 'productivity' | 'metric' | 'report' | 'media'

export interface EntityActionsProps {
  entityType: EntityType
  entityId: string
  isDeleted: boolean
  onMutationSuccess: () => void
  /** The question to ask before deleting, for what cannot be restored. */
  confirmDelete?: string
  canEdit: boolean
  isMerged: boolean
  isEditing: boolean
  onStartEditing: () => void
  onCancelEditing: () => void
  onSave: () => void
  isSaving: boolean
  saveDisabled?: boolean
  onStartMerging?: () => void
  extraActions?: ComponentChildren
}

const deleteEntity = (entityType: EntityType, entityId: string): Promise<void> => {
  if (entityType === 'activity') return softDeleteActivity(entityId)
  if (entityType === 'productivity') return softDeleteProductivity(entityId)
  if (entityType === 'metric') {
    const parsed = parseMetricEntityId(entityId)
    if (!parsed) return Promise.reject(new Error('Invalid metric entity ID'))
    if (!parsed.source) return Promise.reject(new Error('Cannot delete metric without source'))
    return deleteMetricPoint(parsed.metric, parsed.time, parsed.source)
  }
  return Promise.reject(new Error('Unsupported entity type for delete'))
}

const restoreEntity = (entityType: EntityType, entityId: string): Promise<void> => {
  if (entityType === 'activity') return restoreActivity(entityId)
  if (entityType === 'productivity') return restoreProductivity(entityId)
  return Promise.reject(new Error('Unsupported entity type for restore'))
}

const PencilIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
    <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
    <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
  </svg>
)

const DeleteEntity = ({
  entityType,
  entityId,
  confirmDelete,
  onDeleted,
}: Pick<EntityActionsProps, 'confirmDelete' | 'entityId' | 'entityType'> & { onDeleted: () => void }) => {
  const deleteMutation = useMutation({
    mutationFn: () => deleteEntity(entityType, entityId),
    onSuccess: onDeleted,
  })

  return (
    <>
      {confirmDelete ? (
        <ConfirmButton
          label="Delete"
          confirmMessage={confirmDelete}
          onConfirm={() => deleteMutation.mutate()}
          isPending={deleteMutation.isPending}
          pendingLabel="Deleting..."
        />
      ) : (
        <button
          class="btn-danger"
          onClick={() => deleteMutation.mutate()}
          disabled={deleteMutation.isPending}
          type="button"
        >
          {deleteMutation.isPending ? 'Deleting...' : 'Delete'}
        </button>
      )}
      {deleteMutation.isError && (
        <p class="error" role="alert">
          {apiErrorMessage(deleteMutation.error, 'Failed to delete')}
        </p>
      )}
    </>
  )
}

export const EntityActions = ({
  entityType,
  entityId,
  isDeleted,
  onMutationSuccess,
  confirmDelete,
  canEdit,
  isMerged,
  isEditing,
  onStartEditing,
  onCancelEditing,
  onSave,
  isSaving,
  saveDisabled,
  onStartMerging,
  extraActions,
}: EntityActionsProps) => {
  const restoreMutation = useMutation({
    mutationFn: () => restoreEntity(entityType, entityId),
    onSuccess: onMutationSuccess,
  })

  if (isDeleted) {
    return (
      <div class="deleted-banner">
        This {entityType} has been deleted.
        <button
          class="btn-restore"
          onClick={() => restoreMutation.mutate()}
          disabled={restoreMutation.isPending}
          type="button"
        >
          {restoreMutation.isPending ? 'Restoring...' : 'Restore'}
        </button>
      </div>
    )
  }

  return (
    <div class="entity-actions">
      {canEdit && !isEditing && (
        <button
          class="btn-edit"
          onClick={onStartEditing}
          // Merged-view edit is not blocked: the parent's `onStartEditing`
          // either routes to an existing aurboda override (if one of the
          // sources is already aurboda) or starts an in-place edit that
          // creates a new override on save.
          title={isMerged ? `Edit ${entityType} (creates an aurboda override)` : `Edit ${entityType}`}
          type="button"
        >
          <PencilIcon />
        </button>
      )}
      {!isEditing && extraActions}
      {isEditing && (
        <>
          <button class="btn-primary" onClick={onSave} disabled={isSaving || saveDisabled} type="button">
            {isSaving ? 'Saving...' : 'Save'}
          </button>
          <button class="btn-secondary" onClick={onCancelEditing} type="button">
            Cancel
          </button>
        </>
      )}
      {!isEditing && onStartMerging && (
        <button
          class="btn-secondary"
          onClick={onStartMerging}
          disabled={isMerged}
          title={isMerged ? 'Cannot merge display-merged activities' : 'Merge with nearby activity'}
          type="button"
        >
          Merge
        </button>
      )}
      {!isEditing && (
        <DeleteEntity
          entityType={entityType}
          entityId={entityId}
          confirmDelete={confirmDelete}
          onDeleted={onMutationSuccess}
        />
      )}
    </div>
  )
}
