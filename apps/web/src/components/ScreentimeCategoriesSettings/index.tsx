import type { ScreentimeCategory } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { markRecategorizing } from '../../pages/ScreentimeCategories/recategorization'
import {
  apiErrorMessage,
  createScreentimeCategory,
  deleteScreentimeCategory,
  fetchDefaultScreentimeCategories,
  fetchScreentimeCategories,
  importAwCategories,
} from '../../state/api'
import { newId } from '../../utils/uuid'
import { buildCategoryTree, type CategoryTreeNode, descendantCount, flattenTree } from './categoryTree'
import './style.css'

const rowIndent = (node: CategoryTreeNode) => `${node.depth * 24 + 8}px`

function GroupRow({ node }: { node: CategoryTreeNode }) {
  return (
    <div class="sc-row sc-group-row" style={{ paddingLeft: rowIndent(node) }}>
      <span class="sc-name">{node.path[node.path.length - 1]}</span>
    </div>
  )
}

function CategoryRow({
  cat,
  categories,
  node,
  onDeleted,
}: {
  cat: ScreentimeCategory
  categories: ScreentimeCategory[]
  node: CategoryTreeNode
  onDeleted: () => void
}) {
  const descendants = descendantCount(categories, cat)

  const deleteMutation = useMutation({
    mutationFn: () => deleteScreentimeCategory(cat.id),
    onSuccess: onDeleted,
  })

  const displayName = cat.name[cat.name.length - 1]

  return (
    <div class="sc-row" style={{ paddingLeft: rowIndent(node) }}>
      <a href={`/screentime-categories/${cat.id}`} class="sc-info sc-row-link">
        {cat.color && <span class="sc-color-dot" style={{ background: cat.color }} />}
        <span class="sc-name">{displayName}</span>
        {cat.rule_regex && <code class="sc-regex">{cat.rule_regex}</code>}
        {cat.exclude_from_screentime && <span class="sc-excluded-badge">excluded</span>}
      </a>
      <div class="sc-actions">
        <button
          type="button"
          class="sc-trash-btn"
          onClick={(e) => {
            e.stopPropagation()
            if (descendants > 0) {
              if (!confirm(`Delete "${cat.name.join(' > ')}" and all its ${descendants} children?`)) {
                return
              }
            } else if (!confirm(`Delete "${cat.name.join(' > ')}"?`)) {
              return
            }
            deleteMutation.mutate()
          }}
          disabled={deleteMutation.isPending}
          title="Delete category"
        >
          {deleteMutation.isPending ? '...' : '🗑'}
        </button>
      </div>
    </div>
  )
}

function CategoryActions({ onUpdated }: { onUpdated: () => void }) {
  const [awUrl, setAwUrl] = useState('http://localhost:5600')
  const [showImport, setShowImport] = useState(false)

  const importMutation = useMutation({
    mutationFn: (options: { url: string; replace: boolean }) => importAwCategories(options),
    onSuccess: onUpdated,
  })

  const loadDefaultsMutation = useMutation({
    mutationFn: async () => {
      const defaults = await fetchDefaultScreentimeCategories()
      for (const cat of defaults) {
        await createScreentimeCategory(cat)
      }
    },
    onSuccess: onUpdated,
  })

  return (
    <div class="sc-actions-section">
      <div class="sc-action-buttons">
        <button
          type="button"
          class="note-action-btn"
          onClick={() => loadDefaultsMutation.mutate()}
          disabled={loadDefaultsMutation.isPending}
        >
          {loadDefaultsMutation.isPending ? 'Loading...' : 'Load Suggested Defaults'}
        </button>
        <button type="button" class="note-action-btn" onClick={() => setShowImport(!showImport)}>
          Import from ActivityWatch
        </button>
      </div>
      {showImport && (
        <div class="sc-import-form">
          <input
            type="text"
            value={awUrl}
            onInput={(e) => setAwUrl((e.target as HTMLInputElement).value)}
            placeholder="ActivityWatch server URL"
            class="sc-input wide"
          />
          <button
            type="button"
            class="note-action-btn"
            onClick={() => importMutation.mutate({ replace: false, url: awUrl })}
            disabled={importMutation.isPending}
          >
            {importMutation.isPending ? 'Importing...' : 'Import (merge)'}
          </button>
          <button
            type="button"
            class="note-action-btn danger"
            onClick={() => {
              if (confirm('Replace ALL existing categories with imported ones?')) {
                importMutation.mutate({ replace: true, url: awUrl })
              }
            }}
            disabled={importMutation.isPending}
          >
            Replace All
          </button>
          {importMutation.isError && (
            <p class="sc-error">{apiErrorMessage(importMutation.error, 'The import failed')}</p>
          )}
        </div>
      )}
    </div>
  )
}

export function ScreentimeCategoriesSettings() {
  const queryClient = useQueryClient()
  const [newCategoryId, setNewCategoryId] = useState(newId)
  // A task later, not now: a re-render in this click's microtasks would swap the href before the router or the new tab reads it.
  const renewCategoryId = () => setTimeout(() => setNewCategoryId(newId()))

  const { data: categories = [], isLoading } = useQuery({
    queryFn: fetchScreentimeCategories,
    queryKey: ['screentime-categories'],
    staleTime: 5 * 60 * 1000,
  })

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['screentime-categories'] })
    markRecategorizing(queryClient)
  }

  if (isLoading) return <p class="loading">Loading categories...</p>

  const flat = flattenTree(buildCategoryTree(categories))

  return (
    <div class="sc-container">
      <div class="sc-header">
        <a
          class="note-action-btn"
          href={`/screentime-categories/${newCategoryId}`}
          onClick={renewCategoryId}
          onAuxClick={renewCategoryId}
        >
          Add category
        </a>
      </div>

      {flat.length === 0 && (
        <p class="sc-empty">No categories yet. Add one or load the suggested defaults to get started.</p>
      )}

      <div class="sc-list">
        {flat.map((node) =>
          node.category ? (
            <CategoryRow
              key={node.category.id}
              cat={node.category}
              categories={categories}
              node={node}
              onDeleted={invalidate}
            />
          ) : (
            <GroupRow key={`group:${node.path.join(' > ')}`} node={node} />
          ),
        )}
      </div>

      <CategoryActions onUpdated={invalidate} />
    </div>
  )
}
