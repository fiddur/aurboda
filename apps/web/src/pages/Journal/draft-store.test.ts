import { describe, expect, test } from 'vitest'

import type { DraftStorage } from './draft-store'

import { uploadPlaceholder } from '../../components/MarkdownEditor/image-upload'
import {
  clearDraftIfConfirmed,
  draftToOffer,
  loadDraft,
  moveDraft,
  NEW_ENTRY_KEY,
  removeDraft,
  saveDraft,
} from './draft-store'
import { emptyEntryForm } from './entry-form'

const memory = (): DraftStorage & { map: Map<string, string> } => {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    map,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, value),
  }
}

const form = { ...emptyEntryForm(new Date(2026, 10, 20, 9, 0)), content: 'Walked to the lake' }

describe('the draft store', () => {
  test('saves and loads a draft by entry', () => {
    const storage = memory()
    saveDraft(storage, { edited_at: 5, form, key: 'abc' })
    expect(loadDraft(storage, 'abc')).toEqual({ edited_at: 5, form, key: 'abc' })
    expect(loadDraft(storage, 'other')).toBeUndefined()
  })

  test('ignores what it cannot read, and survives a storage that throws', () => {
    const storage = memory()
    storage.setItem('aurboda.journal.draft.abc', '{not json')
    expect(loadDraft(storage, 'abc')).toBeUndefined()
    const broken: DraftStorage = {
      getItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      },
    }
    expect(() => saveDraft(broken, { edited_at: 1, form, key: 'x' })).not.toThrow()
    expect(loadDraft(broken, 'x')).toBeUndefined()
    expect(() => removeDraft(broken, 'x')).not.toThrow()
    expect(loadDraft(undefined, 'x')).toBeUndefined()
  })

  test('is cleared only when the server confirmed exactly that content', () => {
    const storage = memory()
    saveDraft(storage, {
      edited_at: 5,
      form: { ...form, content: 'Walked to the lake and back' },
      key: 'abc',
    })
    clearDraftIfConfirmed(storage, 'abc', form)
    expect(loadDraft(storage, 'abc')).toBeDefined()
    clearDraftIfConfirmed(storage, 'abc', { ...form, content: 'Walked to the lake and back' })
    expect(loadDraft(storage, 'abc')).toBeUndefined()
  })

  test('newer typing than what the server confirmed is from then on made from that version', () => {
    const storage = memory()
    saveDraft(storage, { based_on: 'v1', edited_at: 5, form: { ...form, content: 'Walked on' }, key: 'abc' })
    clearDraftIfConfirmed(storage, 'abc', form, 'v2')
    expect(loadDraft(storage, 'abc')).toMatchObject({
      based_on: 'v2',
      edited_at: 5,
      form: { content: 'Walked on' },
    })
  })

  test('keeps no picture still on its way, since its upload ends with the page', () => {
    const storage = memory()
    const uploading = { ...form, content: `Walked to the lake\n${uploadPlaceholder('lake.jpg')}\n` }
    saveDraft(storage, { edited_at: 5, form: uploading, key: 'abc' })
    expect(loadDraft(storage, 'abc')?.form).toEqual(form)
    expect(storage.map.get('aurboda.journal.draft.abc')).not.toContain('Uploading')
  })

  test('a draft stored with a placeholder before drafts dropped them comes back without it', () => {
    const storage = memory()
    const uploading = { ...form, content: `Walked to the lake\n${uploadPlaceholder('lake.jpg')}\n` }
    storage.setItem(
      'aurboda.journal.draft.abc',
      JSON.stringify({ edited_at: 5, form: uploading, key: 'abc' }),
    )
    expect(loadDraft(storage, 'abc')?.form).toEqual(form)
  })

  test('a new entry holding nothing but a picture on its way is not offered', () => {
    const storage = memory()
    const uploading = { ...form, content: `${uploadPlaceholder('lake.jpg')}\n` }
    storage.setItem(
      'aurboda.journal.draft.new',
      JSON.stringify({ edited_at: 5, form: uploading, key: NEW_ENTRY_KEY }),
    )
    expect(draftToOffer(loadDraft(storage, NEW_ENTRY_KEY), undefined)).toBeUndefined()
  })

  test('follows a new entry to its id', () => {
    const storage = memory()
    saveDraft(storage, { edited_at: 5, form, key: NEW_ENTRY_KEY })
    moveDraft(storage, NEW_ENTRY_KEY, 'abc')
    expect(loadDraft(storage, NEW_ENTRY_KEY)).toBeUndefined()
    expect(loadDraft(storage, 'abc')?.form).toEqual(form)
  })
})

describe('draftToOffer', () => {
  const draft = { edited_at: new Date('2026-11-20T10:00:00Z').getTime(), form, key: 'abc' }

  test('offers a newer draft that says something else', () => {
    expect(
      draftToOffer(draft, { form: { ...form, content: 'Old' }, updated_at: '2026-11-20T09:00:00Z' }),
    ).toBe(draft)
  })

  test('not one the server already has, nor one older than the server version', () => {
    expect(draftToOffer(draft, { form, updated_at: '2026-11-20T09:00:00Z' })).toBeUndefined()
    expect(
      draftToOffer(draft, { form: { ...form, content: 'Newer' }, updated_at: '2026-11-20T11:00:00Z' }),
    ).toBeUndefined()
  })

  test('one that knows its version whenever it says something else, however old it is', () => {
    const known = { ...draft, based_on: '2026-11-20T09:00:00Z' }
    const theirs = { form: { ...form, content: 'Theirs' }, updated_at: '2026-11-20T11:00:00Z' }
    expect(draftToOffer(known, theirs)).toBe(known)
    expect(draftToOffer(known, { ...theirs, form })).toBeUndefined()
  })

  test('a new entry offers any draft with words in it', () => {
    expect(draftToOffer(draft, undefined)).toBe(draft)
    expect(draftToOffer({ ...draft, form: { ...form, content: '  ' } }, undefined)).toBeUndefined()
    expect(draftToOffer(undefined, undefined)).toBeUndefined()
  })
})

describe('links of a draft', () => {
  test('a draft keeps its links across a reload, and an older draft without them reads as none', () => {
    const storage = memory()
    const anna = {
      entity_id: '00000000-0000-4000-8000-00000000000a',
      entity_type: 'person' as const,
      label: 'Anna',
    }
    saveDraft(storage, { edited_at: 1, form: { ...form, related: [anna] }, key: 'e1' })
    expect(loadDraft(storage, 'e1')?.form.related).toEqual([anna])

    const { related: _dropped, ...older } = form
    storage.setItem('aurboda.journal.draft.e2', JSON.stringify({ edited_at: 1, form: older, key: 'e2' }))
    expect(loadDraft(storage, 'e2')?.form.related).toEqual([])

    storage.setItem(
      'aurboda.journal.draft.e3',
      JSON.stringify({ edited_at: 1, form: { ...form, related: [{ entity_id: 1 }] }, key: 'e3' }),
    )
    expect(loadDraft(storage, 'e3')).toBeUndefined()
  })
})
