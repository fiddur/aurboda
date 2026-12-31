import type { AccountStorage } from '../../state/account-storage'
import type { EntryForm } from './entry-form'

import { withoutUploadPlaceholders } from '../../components/MarkdownEditor/image-upload'
import { sameEntry } from './entry-form'
import { isRelatedLink } from './related'

/** The part of `Storage` the drafts use, so tests can hand in a plain map. */
export type DraftStorage = AccountStorage

export const NEW_ENTRY_KEY = 'new'

/** A local copy of what is in the editor, kept until the server has confirmed exactly this. */
export interface EntryDraft {
  /** The entry's id, or `new` before its first save gave it one. */
  key: string
  form: EntryForm
  /** When it was last changed, ms since the epoch. */
  edited_at: number
  /** The `updated_at` of the version it was made from, where that was known. */
  based_on?: string
}

const storageKey = (key: string) => `aurboda.journal.draft.${key}`

/** A picture still on its way is gone once the page is: its placeholder would never resolve. */
const settled = (form: EntryForm): EntryForm => ({
  ...form,
  content: withoutUploadPlaceholders(form.content),
})

const isForm = (value: unknown): value is EntryForm => {
  if (typeof value !== 'object' || value === null) return false
  const form = value as Record<string, unknown>
  return (
    typeof form.title === 'string' &&
    typeof form.content === 'string' &&
    Array.isArray(form.tags) &&
    typeof form.allDay === 'boolean' &&
    typeof form.date === 'string' &&
    typeof form.start === 'string' &&
    typeof form.end === 'string' &&
    (form.related === undefined || (Array.isArray(form.related) && form.related.every(isRelatedLink)))
  )
}

/** Storage can be full, blocked or absent (a private window): losing the local copy must never break the editor. */
const attempt = <T>(run: () => T, fallback: T): T => {
  try {
    return run()
  } catch {
    return fallback
  }
}

export const loadDraft = (storage: DraftStorage | undefined, key: string): EntryDraft | undefined =>
  attempt(() => {
    const raw = storage?.getItem(storageKey(key))
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<EntryDraft>
    if (parsed.key !== key || typeof parsed.edited_at !== 'number' || !isForm(parsed.form)) return undefined
    return {
      ...(typeof parsed.based_on === 'string' ? { based_on: parsed.based_on } : {}),
      edited_at: parsed.edited_at,
      form: settled({ ...parsed.form, related: parsed.form.related ?? [] }),
      key,
    }
  }, undefined)

export const saveDraft = (storage: DraftStorage | undefined, draft: EntryDraft): void =>
  attempt(
    () => storage?.setItem(storageKey(draft.key), JSON.stringify({ ...draft, form: settled(draft.form) })),
    undefined,
  )

export const removeDraft = (storage: DraftStorage | undefined, key: string): void =>
  attempt(() => storage?.removeItem(storageKey(key)), undefined)

/**
 * Clear the draft only when it holds exactly what the server confirmed; newer typing stays, as made from the
 * version that was confirmed.
 */
export const clearDraftIfConfirmed = (
  storage: DraftStorage | undefined,
  key: string,
  confirmed: EntryForm,
  updatedAt?: string,
): void => {
  const draft = loadDraft(storage, key)
  if (!draft) return
  if (sameEntry(draft.form, confirmed)) removeDraft(storage, key)
  else if (updatedAt) saveDraft(storage, { ...draft, based_on: updatedAt })
}

/** The first save gave the entry an id: its draft follows it there. */
export const moveDraft = (storage: DraftStorage | undefined, from: string, to: string): void => {
  const draft = loadDraft(storage, from)
  if (!draft) return
  saveDraft(storage, { ...draft, key: to })
  removeDraft(storage, from)
}

/**
 * A draft worth offering when opening an entry: it says something the server's version does not. Where it is not
 * known which version it was made from, it must also have been written after the server's was saved: an older one
 * is most likely what that one was saved from.
 */
export const draftToOffer = (
  draft: EntryDraft | undefined,
  server: { form: EntryForm; updated_at?: string } | undefined,
): EntryDraft | undefined => {
  if (!draft) return undefined
  if (!server) return draft.form.content.trim() || draft.form.title.trim() ? draft : undefined
  if (sameEntry(draft.form, server.form)) return undefined
  if (draft.based_on) return draft
  const savedAt = server.updated_at ? new Date(server.updated_at).getTime() : 0
  return draft.edited_at > savedAt ? draft : undefined
}
