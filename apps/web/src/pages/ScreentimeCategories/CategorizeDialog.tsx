import type { ScreentimeCategory } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'preact/hooks'

import { buildCategoryTree, flattenTree } from '../../components/ScreentimeCategoriesSettings/categoryTree'
import {
  apiErrorMessage,
  createScreentimeCategory,
  fetchScreentimeCategoryById,
  updateScreentimeCategory,
} from '../../state/api'
import { markRecategorizing } from './recategorization'
import { appendRuleTerm, escapeRegexChars, suggestTitleKeyword } from './rules'

const NEW_CATEGORY = '__new__'

export interface AddedPattern {
  ignoreCase: boolean
  regex: string
}

const categoryPath = (category: ScreentimeCategory): string => category.name.join(' > ')

export function CategorizeDialog({
  app,
  categories,
  category,
  initialCategoryId,
  onDone,
  onCancel,
}: {
  app: { activity: string; title?: string }
  categories: ScreentimeCategory[]
  category?: ScreentimeCategory
  initialCategoryId?: string
  onDone: (categoryId: string, added: AddedPattern) => void
  onCancel: () => void
}) {
  const queryClient = useQueryClient()
  const ordered = flattenTree(buildCategoryTree(categories)).flatMap((node) => node.category ?? [])
  const titleKeyword = app.title ? suggestTitleKeyword(app.title) : undefined
  const [customTerm, setCustomTerm] = useState('')
  const [selectedOption, setSelectedOption] = useState<'app' | 'title' | 'custom'>(
    titleKeyword ? 'title' : 'app',
  )
  const [targetId, setTargetId] = useState<string>(() => {
    if (initialCategoryId && ordered.some((c) => c.id === initialCategoryId)) return initialCategoryId
    return ordered[0]?.id ?? NEW_CATEGORY
  })
  const [newName, setNewName] = useState('')

  const isNew = !category && targetId === NEW_CATEGORY

  const selectedTerm = (() => {
    switch (selectedOption) {
      case 'app':
        return app.activity
      case 'title':
        return titleKeyword ?? app.activity
      case 'custom':
        return customTerm.trim()
    }
  })()

  const mutation = useMutation({
    mutationFn: async (term: string): Promise<{ id: string; added: AddedPattern }> => {
      const regex = escapeRegexChars(term)
      if (isNew) {
        const created = await createScreentimeCategory({
          name: [newName.trim()],
          rule_regex: regex,
          rule_type: 'regex',
        })
        return { added: { ignoreCase: true, regex }, id: created.id }
      }
      const id = category?.id ?? targetId
      const fresh = await fetchScreentimeCategoryById(id)
      if (!fresh) throw new Error('The category is gone. Pick another one.')
      await updateScreentimeCategory(id, {
        rule_regex: appendRuleTerm(fresh.rule_regex, term),
        rule_type: 'regex',
      })
      return { added: { ignoreCase: fresh.ignore_case, regex }, id }
    },
    onSuccess: ({ added, id }) => {
      queryClient.invalidateQueries({ queryKey: ['screentime-categories'] })
      queryClient.invalidateQueries({ queryKey: ['screentime-category', id] })
      markRecategorizing(queryClient)
      onDone(id, added)
    },
  })

  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel
  const pendingRef = useRef(mutation.isPending)
  pendingRef.current = mutation.isPending
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pendingRef.current) cancelRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const cancel = () => {
    if (!mutation.isPending) onCancel()
  }

  const canConfirm = !mutation.isPending && !!selectedTerm && (!isNew || !!newName.trim())

  return (
    <div class="add-confirm-backdrop" onClick={cancel}>
      <div
        class="add-confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="categorize-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h4 id="categorize-dialog-title">
          {category ? `Add to ${categoryPath(category)}` : `Categorize ${app.activity}`}
        </h4>
        {!category && (
          <div class="categorize-target">
            <label class="categorize-field">
              <span class="categorize-field-label">Category</span>
              <select
                value={targetId}
                onChange={(e) => setTargetId((e.target as HTMLSelectElement).value)}
                disabled={mutation.isPending}
              >
                {ordered.map((c) => (
                  <option key={c.id} value={c.id}>
                    {categoryPath(c)}
                  </option>
                ))}
                <option value={NEW_CATEGORY}>New category…</option>
              </select>
            </label>
            {isNew && (
              <label class="categorize-field">
                <span class="categorize-field-label">Name</span>
                <input
                  type="text"
                  value={newName}
                  onInput={(e) => setNewName((e.target as HTMLInputElement).value)}
                  placeholder="New category name"
                  disabled={mutation.isPending}
                />
              </label>
            )}
          </div>
        )}
        <p class="add-confirm-desc">
          Choose what to match. The term will be added to the category's matching rule.
        </p>
        <div class="add-confirm-options">
          <label class="add-confirm-option">
            <input
              type="radio"
              name="match-type"
              checked={selectedOption === 'app'}
              onChange={() => setSelectedOption('app')}
            />
            <div>
              <strong>App name</strong> — matches all <em>{app.activity}</em> usage
              <div class="add-confirm-preview">
                <code>{escapeRegexChars(app.activity)}</code>
              </div>
            </div>
          </label>
          {titleKeyword && (
            <label class="add-confirm-option">
              <input
                type="radio"
                name="match-type"
                checked={selectedOption === 'title'}
                onChange={() => setSelectedOption('title')}
              />
              <div>
                <strong>Title keyword</strong> — matches windows containing <em>{titleKeyword}</em>
                <div class="add-confirm-preview">
                  <code>{escapeRegexChars(titleKeyword)}</code>
                </div>
              </div>
            </label>
          )}
          <label class="add-confirm-option">
            <input
              type="radio"
              name="match-type"
              checked={selectedOption === 'custom'}
              onChange={() => setSelectedOption('custom')}
            />
            <div>
              <strong>Custom term</strong>
              {selectedOption === 'custom' && (
                <div class="add-confirm-custom-input">
                  <input
                    type="text"
                    value={customTerm}
                    onInput={(e) => setCustomTerm((e.target as HTMLInputElement).value)}
                    placeholder="Type a matching term..."
                    autoFocus
                  />
                </div>
              )}
            </div>
          </label>
        </div>
        {mutation.isError && (
          <p class="categorize-error" role="alert">
            {apiErrorMessage(
              mutation.error,
              mutation.error instanceof Error ? mutation.error.message : 'Could not add the term.',
            )}
          </p>
        )}
        <div class="add-confirm-actions">
          <button
            type="button"
            class="app-action-btn add"
            onClick={() => mutation.mutate(selectedTerm)}
            disabled={!canConfirm}
          >
            {mutation.isPending ? 'Saving...' : `Add "${selectedTerm}"`}
          </button>
          <button type="button" class="app-action-btn" onClick={cancel} disabled={mutation.isPending}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
