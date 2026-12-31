// @vitest-environment jsdom
import type { NoteDetail } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const storage = new Map<string, string>()
  return {
    keep: vi.fn(),
    kept: new Map<string, unknown>(),
    storage: {
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: (key: string) => void storage.delete(key),
      setItem: (key: string, value: string) => void storage.set(key, value),
    },
    stored: storage,
  }
})
vi.mock('../../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../../state/account-storage', () => ({ useAccountStorage: () => mocks.storage }))
vi.mock('../../state/api', () => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  fetchNote: vi.fn(),
  updateJournalEntry: vi.fn(),
}))
vi.mock('../../state/kept', () => ({
  keptQueries: {
    keep: mocks.keep,
    withKept: async (key: unknown[], run: () => Promise<unknown>) => {
      try {
        return await run()
      } catch (error) {
        const kept = mocks.kept.get(JSON.stringify(key))
        if (kept) return kept
        throw error
      }
    },
  },
}))
vi.mock('./Attachments', () => ({}))
vi.mock('../../components/CommentThread', () => ({ CommentThread: () => null }))
vi.mock('./EntryContextLine', () => ({ EntryContextLine: () => null }))
vi.mock('./EntryNeighbors', () => ({ EntryNeighbors: () => null }))
vi.mock('./EntryReadView', () => ({ EntryReadView: () => null }))
vi.mock('./JournalList', () => ({ JOURNAL_KEY: ['journal'], JOURNAL_TAGS_KEY: ['journal', 'tags'] }))
vi.mock('./LinkSuggestions', () => ({ LinkSuggestions: () => null }))
vi.mock('./MentionEditor', () => ({ MentionEditor: () => null }))
vi.mock('./Recorder', () => ({ Recorder: () => null }))
vi.mock('./Related', () => ({ RelatedRow: () => null }))
vi.mock('./Templates', () => ({ useTemplates: () => ({ data: [] }) }))

import { fetchNote, updateJournalEntry } from '../../state/api'
import { isPageHeld } from '../../state/page-hold'
import { serverReach } from '../../state/server-reach'
import { formFromNote } from './entry-form'
import { EntryEditor } from './EntryEditor'

const note = (title: string, updated_at = '2026-12-01T10:00:00Z') =>
  ({
    content: 'Text',
    date: '2026-12-01',
    entity_id: null,
    entity_type: 'day',
    id: 'n1',
    title,
    updated_at,
  }) as unknown as NoteDetail
const noAnswer = () => new AxiosError('Network Error', 'ERR_NETWORK')

let root: HTMLElement
let client: QueryClient
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)))
const open = async (id: string | undefined) => {
  await act(() =>
    render(h(QueryClientProvider, { client }, h(LocationProvider, {}, h(EntryEditor, { id }))), root),
  )
  await settle()
}
const title = () => root.querySelector<HTMLInputElement>('.journal-title-input')
const type = (text: string) =>
  act(() => {
    title()!.value = text
    title()!.dispatchEvent(new Event('input', { bubbles: true }))
  })

const press = (label: string) =>
  act(() => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!.click())
const DRAFT_KEY = 'aurboda.journal.draft.n1'

const goAway = async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  await serverReach.check()
  vi.mocked(fetchNote).mockRejectedValue(noAnswer())
  vi.mocked(updateJournalEntry).mockRejectedValue(noAnswer())
}
const comeBack = async (answer: NoteDetail) => {
  vi.mocked(fetchNote).mockResolvedValue(answer)
  await act(() => serverReach.answered())
  await settle()
}

beforeEach(() => {
  mocks.stored.clear()
  mocks.kept.clear()
  client = new QueryClient()
  root = document.createElement('div')
  document.body.append(root)
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  client.clear()
  serverReach.answered()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('an entry while the server cannot be reached', () => {
  it('shows the kept copy, saves nothing by itself, and gives way to the server’s once it is back', async () => {
    mocks.kept.set('["note","n1"]', note('Kept'))
    await goAway()
    await open('n1')
    expect(title()?.value).toBe('Kept')
    expect(updateJournalEntry).not.toHaveBeenCalled()
    await comeBack(note('Newer', '2026-12-02T10:00:00Z'))
    expect(title()?.value).toBe('Newer')
    expect(updateJournalEntry).not.toHaveBeenCalled()
  })

  it('is not mounted anew by the page around it, since it loads itself again', async () => {
    await open('n1')
    expect(isPageHeld()).toBe(true)
    await act(() => render(null, root))
    expect(isPageHeld()).toBe(false)
  })

  it('leaves what was changed meanwhile, also as a draft', async () => {
    mocks.kept.set('["note","n1"]', note('Kept'))
    await goAway()
    await open('n1')
    await type('Mine')
    await comeBack(note('Newer', '2026-12-02T10:00:00Z'))
    expect(title()?.value).toBe('Mine')
    expect(fetchNote).toHaveBeenCalledOnce()
    expect([...mocks.stored.values()].join()).toContain('Mine')
  })

  it('says that it could not be loaded, not that it may be gone, and loads it once it can', async () => {
    await goAway()
    await open('n1')
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('This entry could not be loaded.')
    await comeBack(note('There'))
    expect(root.querySelector('[role="alert"]')).toBeNull()
    expect(title()?.value).toBe('There')
  })

  it('leaves the text of a new entry alone when the server is back', async () => {
    await goAway()
    await open(undefined)
    await type('New')
    await comeBack(note('Other'))
    expect(title()?.value).toBe('New')
    expect(fetchNote).not.toHaveBeenCalled()
  })
})

describe('a draft taken up while its entry could not be loaded', () => {
  const FIRST = '2026-12-01T10:00:00Z'
  const LATER = '2026-12-02T10:00:00Z'
  const keepDraft = (text: string, based_on?: string) => {
    const form = { ...formFromNote(note(text)) }
    mocks.stored.set(
      DRAFT_KEY,
      JSON.stringify({ based_on, edited_at: Date.parse('2026-12-01T12:00:00Z'), form, key: 'n1' }),
    )
  }
  const openAway = async () => {
    await goAway()
    await open('n1')
    await press('Use it')
  }
  const saved = () =>
    vi.mocked(updateJournalEntry).mockResolvedValue({ kind: 'saved', note: note('Draft', LATER) })

  it('is what the editor shows', async () => {
    keepDraft('Draft', FIRST)
    await openAway()
    expect(title()?.value).toBe('Draft')
  })

  it('is saved over the version it was made from once the server is back', async () => {
    keepDraft('Draft', FIRST)
    await openAway()
    await type('Draft and more')
    saved()
    await comeBack(note('First', FIRST))
    expect(title()?.value).toBe('Draft and more')
    expect(updateJournalEntry).toHaveBeenCalledExactlyOnceWith(
      'n1',
      expect.objectContaining({ expected_updated_at: FIRST, title: 'Draft and more' }),
    )
    expect(root.querySelector('.journal-offer, .journal-conflict')).toBeNull()
  })

  it.each([
    ['another version', FIRST],
    ['a version it does not know of', undefined],
  ])('neither gives way to %s nor replaces it, but asks', async (_what, basedOn) => {
    keepDraft('Draft', basedOn)
    await openAway()
    await comeBack(note('Theirs', LATER))
    expect(title()?.value).toBe('Draft')
    expect(updateJournalEntry).not.toHaveBeenCalled()
    expect(root.querySelector('.journal-conflict')?.textContent).toContain('Theirs')
    saved()
    await press('Keep mine')
    await settle()
    expect(updateJournalEntry).toHaveBeenCalledExactlyOnceWith(
      'n1',
      expect.objectContaining({ expected_updated_at: LATER, title: 'Draft' }),
    )
  })

  it('still asks when it was taken up twice before the server was back', async () => {
    keepDraft('Draft', FIRST)
    await openAway()
    await act(() => render(null, root))
    await open('n1')
    await press('Use it')
    await comeBack(note('Theirs', LATER))
    expect(root.querySelector('.journal-conflict')).not.toBeNull()
  })

  it('is not replaced by an answer that was already on its way', async () => {
    keepDraft('Draft', FIRST)
    await goAway()
    await open('n1')
    let answer: (loaded: NoteDetail) => void = () => undefined
    vi.mocked(fetchNote).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    await act(() => serverReach.answered())
    await press('Use it')
    vi.mocked(fetchNote).mockResolvedValue(note('Theirs', LATER))
    await act(() => answer(note('Theirs', LATER)))
    await settle()
    expect(title()?.value).toBe('Draft')
    expect(root.querySelector('.journal-conflict')).not.toBeNull()
  })
})

describe('a draft of an entry that was loaded', () => {
  const FIRST = '2026-12-01T10:00:00Z'
  const LATER = '2026-12-02T10:00:00Z'
  const keepDraft = (text: string, edited_at: string, based_on: string | undefined = FIRST) =>
    mocks.stored.set(
      DRAFT_KEY,
      JSON.stringify({
        based_on,
        edited_at: Date.parse(edited_at),
        form: formFromNote(note(text)),
        key: 'n1',
      }),
    )
  const offer = () => root.querySelector('.journal-offer')
  const conflict = () => root.querySelector('.journal-conflict')
  const saved = (text: string) =>
    vi
      .mocked(updateJournalEntry)
      .mockResolvedValue({ kind: 'saved', note: note(text, '2026-12-04T10:00:00Z') })

  it.each([
    ['before', '2026-12-01T12:00:00Z'],
    ['after', '2026-12-03T12:00:00Z'],
  ])('asks which to keep when it was last changed %s another version was saved', async (_when, edited_at) => {
    keepDraft('Draft', edited_at)
    vi.mocked(fetchNote).mockResolvedValue(note('Theirs', LATER))
    await open('n1')
    expect(title()?.value).toBe('Theirs')
    await press('Use it')
    await settle()
    expect(updateJournalEntry).not.toHaveBeenCalled()
    expect(title()?.value).toBe('Draft')
    expect(conflict()?.textContent).toContain('Theirs')
    saved('Draft')
    await press('Keep mine')
    await settle()
    expect(updateJournalEntry).toHaveBeenCalledExactlyOnceWith(
      'n1',
      expect.objectContaining({ expected_updated_at: LATER, title: 'Draft' }),
    )
  })

  it('still asks after the page was left without a choice, whatever was typed meanwhile', async () => {
    keepDraft('Draft', '2026-12-01T12:00:00Z')
    vi.mocked(fetchNote).mockResolvedValue(note('Theirs', LATER))
    await open('n1')
    await press('Use it')
    await settle()
    await type('Draft and more')
    await act(() => render(null, root))
    await open('n1')
    await press('Use it')
    await settle()
    expect(title()?.value).toBe('Draft and more')
    expect(conflict()?.textContent).toContain('Theirs')
    expect(updateJournalEntry).not.toHaveBeenCalled()
  })

  it('is saved like any change when the entry is still the version it was made from', async () => {
    keepDraft('Draft', '2026-12-01T12:00:00Z')
    vi.mocked(fetchNote).mockResolvedValue(note('First', FIRST))
    await open('n1')
    await press('Use it')
    saved('Draft')
    await act(() => void title()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    await settle()
    expect(conflict()).toBeNull()
    expect(fetchNote).toHaveBeenCalledOnce()
    expect(updateJournalEntry).toHaveBeenCalledExactlyOnceWith(
      'n1',
      expect.objectContaining({ expected_updated_at: FIRST, title: 'Draft' }),
    )
  })

  it('goes without a word when its save had landed', async () => {
    keepDraft('Draft', '2026-12-01T12:00:00Z')
    vi.mocked(fetchNote).mockResolvedValue(note('Draft', LATER))
    await open('n1')
    expect(offer()).toBeNull()
    expect(mocks.stored.size).toBe(0)
  })
})

describe('an entry the server answers for', () => {
  it('may have been deleted when it is not there', async () => {
    vi.mocked(fetchNote).mockRejectedValue(new Error('404'))
    await open('n1')
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('It may have been deleted.')
  })

  it('is kept as it was saved, with the replies the save does not answer with', async () => {
    vi.mocked(fetchNote).mockResolvedValue({ ...note('First'), replies: [{ content: 'A reply' }] } as never)
    vi.mocked(updateJournalEntry).mockResolvedValue({ kind: 'saved', note: note('Second') })
    await open('n1')
    await type('Second')
    await act(() => void title()!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    await act(() => void title()!.dispatchEvent(new FocusEvent('blur')))
    await settle()
    expect(updateJournalEntry).toHaveBeenCalledOnce()
    expect(mocks.keep).toHaveBeenCalledExactlyOnceWith(
      ['note', 'n1'],
      expect.objectContaining({ replies: [{ content: 'A reply' }], title: 'Second' }),
    )
  })
})
