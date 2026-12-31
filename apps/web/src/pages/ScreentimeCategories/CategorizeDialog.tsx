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
import { useHeldPage } from '../../state/page-hold'
import { markRecategorizing } from './recategorization'
import { appendRuleTerm, escapeRegexChars, suggestEntryTerm } from './rules'
import { type AddedPattern, addedPattern } from './uncategorizedModel'

const NEW_CATEGORY = '__new__'

const categoryPath = (category: ScreentimeCategory): string => category.name.join(' > ')

function TitleOption({
  term,
  isSite,
  checked,
  onSelect,
}: {
  term: string
  isSite: boolean
  checked: boolean
  onSelect: () => void
}) {
  return (
    <label class="add-confirm-option">
      <input type="radio" name="match-type" checked={checked} onChange={onSelect} />
      <div>
        {isSite ? (
          <>
            <strong>Site</strong> — matches browser time on <em>{term}</em>
          </>
        ) : (
          <>
            <strong>Title keyword</strong> — matches windows containing <em>{term}</em>
          </>
        )}
        <div class="add-confirm-preview">
          <code>{escapeRegexChars(term)}</code>
        </div>
      </div>
    </label>
  )
}

export function CategorizeDialog({
  app,
  categories,
  category,
  initialCategoryId,
  onDone,
  onCancel,
}: {
  app: { activity: string; title?: string; is_site?: boolean }
  categories: ScreentimeCategory[]
  category?: ScreentimeCategory
  initialCategoryId?: string
  onDone: (categoryId: string, added: AddedPattern) => void
  onCancel: () => void
}) {
  const queryClient = useQueryClient()
  const ordered = flattenTree(buildCategoryTree(categories)).flatMap((node) => node.category ?? [])
  const suggested = suggestEntryTerm(app)
  useHeldPage()
  const [customTerm, setCustomTerm] = useState('')
  const [selectedOption, setSelectedOption] = useState<'app' | 'title' | 'custom'>(
    suggested ? 'title' : 'app',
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
        return suggested?.term ?? app.activity
      case 'custom':
        return customTerm.trim()
    }
  })()

  const mutation = useMutation({
    mutationFn: async (term: string): Promise<{ id: string; added: AddedPattern }> => {
      if (isNew) {
        const created = await createScreentimeCategory({
          name: [newName.trim()],
          rule_regex: escapeRegexChars(term),
          rule_type: 'regex',
        })
        return { added: addedPattern(created, term), id: created.id }
      }
      const id = category?.id ?? targetId
      const fresh = await fetchScreentimeCategoryById(id)
      if (!fresh) throw new Error('The category is gone. Pick another one.')
      await updateScreentimeCategory(
        id,
        { rule_regex: appendRuleTerm(fresh.rule_regex, term), rule_type: 'regex' },
        { replaces_knowingly: true },
      )
      return { added: addedPattern(fresh, term), id }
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
          {suggested && (
            <TitleOption
              term={suggested.term}
              isSite={suggested.isSite}
              checked={selectedOption === 'title'}
              onSelect={() => setSelectedOption('title')}
            />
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
