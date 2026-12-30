import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { registerNoteTools } from './note-tools.ts'

vi.mock('../services/journal-context.ts', () => ({
  getJournalContext: vi.fn(),
  withJournalContext: vi.fn(),
  withJournalContexts: vi.fn(),
}))

vi.mock('../services/mutations.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getNoteForUser: vi.fn(),
  getNotesForEntity: vi.fn(),
  getNotesInRange: vi.fn(),
  listDeletedNotes: vi.fn(),
  searchNotesForUser: vi.fn(),
}))

vi.mock('../services/note-link-suggestions.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getNoteLinkSuggestions: vi.fn(),
  listNoteLinkSuggestionsPage: vi.fn(),
}))

vi.mock('../services/settings.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getUserTimezone: vi.fn(async () => 'Europe/Stockholm'),
}))

const journalContext = await import('../services/journal-context.ts')
const mutations = await import('../services/mutations.ts')
const suggestions = await import('../services/note-link-suggestions.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const setup = () => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  registerNoteTools(server, 'alice')
  return (name: string, params: Record<string, unknown> = {}) => tools.get(name)!(params)
}

const body = (result: { content: { text: string }[] }) => JSON.parse(result.content[0].text)

const value = {
  decimals: 0,
  id: 'm',
  kind: 'moon' as const,
  label: '🌕',
  name: 'Moon illumination',
  suffix: '%',
  text: '🌕99%',
  value: 99.2,
}

const NOTE_ID = '9d0124e7-d161-4855-a54f-fa8bdb45c4f2'

describe('note tools', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('get_journal_context answers the line for the date and tz', async () => {
    vi.mocked(journalContext.getJournalContext).mockResolvedValue({ date: '2024-03-10', items: [value] })

    const result = await setup()('get_journal_context', { date: '2024-03-10', tz: 'UTC' })

    expect(body(result)).toEqual({ data: { date: '2024-03-10', items: [value] }, success: true })
    expect(journalContext.getJournalContext).toHaveBeenCalledWith(
      'alice',
      '2024-03-10',
      'UTC',
      undefined,
      undefined,
    )
  })

  test("get_journal_context passes a timed entry's instant on, defaulting the day to its day", async () => {
    const weather = {
      decimals: 0,
      id: 'w',
      kind: 'weather' as const,
      label: '⛅',
      name: 'Weather',
      suffix: '°C',
      text: '⛅ 4 °C',
      value: 4.2,
    }
    vi.mocked(journalContext.getJournalContext).mockResolvedValue({
      at: '2024-03-10T23:30:00.000Z',
      date: '2024-03-11',
      items: [weather],
    })

    const result = await setup()('get_journal_context', { at: '2024-03-10T23:30:00.000Z' })

    expect(body(result).data.items).toEqual([weather])
    expect(journalContext.getJournalContext).toHaveBeenCalledWith(
      'alice',
      '2024-03-11',
      'Europe/Stockholm',
      undefined,
      '2024-03-10T23:30:00.000Z',
    )
  })

  test("get_journal_context defaults to today in the user's timezone and to no items", async () => {
    vi.mocked(journalContext.getJournalContext).mockResolvedValue(undefined)
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(new Date())

    const result = await setup()('get_journal_context')

    expect(body(result)).toEqual({ data: { date: today, items: [] }, success: true })
  })

  test('get_note carries the context line', async () => {
    const note = {
      content: 'A day',
      created_at: '2024-03-10T12:00:00.000Z',
      date: '2024-03-10',
      entity_id: null,
      entity_type: 'day' as const,
      id: NOTE_ID,
      tags: [],
      updated_at: '2024-03-10T12:00:00.000Z',
    }
    vi.mocked(mutations.getNoteForUser).mockResolvedValue({ data: note, success: true })
    vi.mocked(journalContext.withJournalContext).mockImplementation(async (_user, n) => ({
      ...n,
      context: { date: '2024-03-10', items: [value] },
    }))

    const result = await setup()('get_note', { id: NOTE_ID, tz: 'UTC' })

    expect(body(result).data.context).toEqual({ date: '2024-03-10', items: [value] })
    expect(journalContext.withJournalContext).toHaveBeenCalledWith('alice', note, 'UTC')
  })

  describe('include_context on the lists', () => {
    const entry = {
      content: 'A day',
      created_at: '2024-03-10T12:00:00.000Z',
      date: '2024-03-10',
      entity_id: null,
      entity_type: 'day' as const,
      id: NOTE_ID,
      tags: [],
      updated_at: '2024-03-10T12:00:00.000Z',
    }
    const context = { date: '2024-03-10', items: [value] }

    beforeEach(() => {
      vi.mocked(mutations.getNotesInRange).mockResolvedValue([entry])
      vi.mocked(mutations.searchNotesForUser).mockResolvedValue({
        data: [entry],
        next_cursor: null,
        success: true,
      })
      vi.mocked(journalContext.withJournalContexts).mockImplementation(async (_user, notes) =>
        notes.map((n) => ({ ...n, context })),
      )
    })

    const range = { from: '2024-03-10T00:00:00Z', to: '2024-03-11T00:00:00Z', tz: 'UTC' }

    test('a window of instants adds the context lines only when asked', async () => {
      const call = setup()
      expect(body(await call('search_notes', range)).data[0].context).toBeUndefined()
      expect(journalContext.withJournalContexts).not.toHaveBeenCalled()

      const result = await call('search_notes', { ...range, include_context: true })
      expect(body(result).data[0].context).toEqual(context)
      expect(journalContext.withJournalContexts).toHaveBeenCalledWith('alice', [entry], 'UTC')
    })

    test("search_notes adds the context lines only when asked, in the user's timezone by default", async () => {
      const call = setup()
      expect(body(await call('search_notes', {})).data[0].context).toBeUndefined()
      expect(journalContext.withJournalContexts).not.toHaveBeenCalled()

      const result = await call('search_notes', { include_context: true })
      expect(body(result).data[0].context).toEqual(context)
      expect(journalContext.withJournalContexts).toHaveBeenCalledWith('alice', [entry], 'Europe/Stockholm')

      await call('search_notes', { include_context: true, tz: 'UTC' })
      expect(journalContext.withJournalContexts).toHaveBeenLastCalledWith('alice', [entry], 'UTC')
    })
  })

  describe('search_notes', () => {
    const entry = {
      content: 'A comment',
      created_at: '2024-03-10T12:00:00.000Z',
      entity_id: NOTE_ID,
      entity_type: 'activity' as const,
      id: NOTE_ID,
      tags: [],
      updated_at: '2024-03-10T12:00:00.000Z',
    }
    const DAY = { from: '2024-03-10', to: '2024-03-11' }
    const WINDOW = { from: '2024-03-10T00:00:00Z', to: '2024-03-11T00:00:00Z' }
    const ENTITY = { entity_id: NOTE_ID, entity_type: 'activity' }

    const nothingRead = () => {
      expect(mutations.getNotesForEntity).not.toHaveBeenCalled()
      expect(mutations.getNotesInRange).not.toHaveBeenCalled()
      expect(mutations.listDeletedNotes).not.toHaveBeenCalled()
      expect(mutations.searchNotesForUser).not.toHaveBeenCalled()
    }

    test('two dates search the journal, with every filter', async () => {
      vi.mocked(mutations.searchNotesForUser).mockResolvedValue({
        data: [entry],
        next_cursor: 'next',
        success: true,
        total: 3,
      })
      const filters = { ...DAY, limit: 5, needs_text: true, q: 'run', tags: 'travel', tz: 'UTC' }

      expect(body(await setup()('search_notes', filters))).toMatchObject({
        next_cursor: 'next',
        success: true,
        total: 3,
      })
      expect(mutations.searchNotesForUser).toHaveBeenCalledWith('alice', filters)
      expect(mutations.getNotesInRange).not.toHaveBeenCalled()
    })

    test('answers the reason the search refuses its filters for', async () => {
      const { searchNotesForUser } = await vi.importActual<typeof mutations>('../services/mutations.ts')
      vi.mocked(mutations.searchNotesForUser).mockImplementation(searchNotesForUser)
      const call = setup()

      expect(await call('search_notes', { from: '2024-03-11', to: '2024-03-10' })).toEqual({
        content: [{ text: 'to must not precede from', type: 'text' }],
        isError: true,
      })
      expect((await call('search_notes', { related_type: 'person' })).isError).toBe(true)
      expect((await call('search_notes', { entity_types: 'note' })).isError).toBe(true)
    })

    test('two instants list what is anchored between them, without pages', async () => {
      vi.mocked(mutations.getNotesInRange).mockResolvedValue([entry])

      const answer = body(await setup()('search_notes', { ...WINDOW, needs_text: true, tz: 'UTC' }))

      expect(answer).toEqual({
        data: [
          { ...entry, created_at: '2024-03-10T12:00:00+00:00', updated_at: '2024-03-10T12:00:00+00:00' },
        ],
        success: true,
        tz: 'UTC',
      })
      expect(mutations.getNotesInRange).toHaveBeenCalledWith(
        'alice',
        new Date(WINDOW.from),
        new Date(WINDOW.to),
        'UTC',
        { needs_text: true },
      )
      expect(mutations.searchNotesForUser).not.toHaveBeenCalled()
    })

    test('entity_type with entity_id list the comments on that entity', async () => {
      vi.mocked(mutations.getNotesForEntity).mockResolvedValue([entry])

      const answer = body(await setup()('search_notes', { ...ENTITY, tz: 'UTC' }))

      expect(answer).toMatchObject({ data: [{ id: NOTE_ID }], success: true, tz: 'UTC' })
      expect(mutations.getNotesForEntity).toHaveBeenCalledWith('alice', 'activity', NOTE_ID)
    })

    test('deleted lists what can be restored', async () => {
      vi.mocked(mutations.listDeletedNotes).mockResolvedValue([])

      expect(body(await setup()('search_notes', { deleted: true, tz: 'UTC' }))).toEqual({
        data: [],
        success: true,
      })
      expect(mutations.listDeletedNotes).toHaveBeenCalledWith('alice')
    })

    const BOTH = 'Give from and to both as instants, or as dates.'

    test.each([
      [{ from: DAY.from, to: WINDOW.to }, BOTH],
      [{ from: WINDOW.from, to: DAY.to }, BOTH],
      [{ from: WINDOW.from }, BOTH],
      [{ to: WINDOW.to }, BOTH],
      [
        { ...WINDOW, cursor: 'c', limit: 5, q: 'run' },
        'A window of instants does not take cursor or limit or q.',
      ],
      [{ entity_type: 'activity' }, 'entity_type and entity_id go together.'],
      [{ entity_id: NOTE_ID }, 'entity_type and entity_id go together.'],
      [{ ...ENTITY, ...WINDOW }, 'entity_type with entity_id does not take from or to.'],
      [{ ...ENTITY, include_context: true }, 'entity_type with entity_id does not take include_context.'],
      [{ ...ENTITY, deleted: true }, 'deleted does not take entity_id or entity_type.'],
      [{ deleted: true, q: 'run' }, 'deleted does not take q.'],
    ])('refuses %j before it reads anything', async (params, message) => {
      expect(await setup()('search_notes', params)).toEqual({
        content: [{ text: message, type: 'text' }],
        isError: true,
      })
      nothingRead()
    })
  })

  describe('list_note_link_suggestions', () => {
    test('without an id pages through the journal', async () => {
      vi.mocked(suggestions.listNoteLinkSuggestionsPage).mockResolvedValue({
        data: [],
        success: true,
      } as never)

      const answer = body(await setup()('list_note_link_suggestions', { limit: 5, tz: 'UTC' }))

      expect(answer).toMatchObject({ success: true, tz: 'UTC' })
      expect(suggestions.listNoteLinkSuggestionsPage).toHaveBeenCalledWith('alice', { limit: 5, tz: 'UTC' })
    })

    test('with an id answers that entry, as a tool error when there is none', async () => {
      vi.mocked(suggestions.getNoteLinkSuggestions).mockResolvedValueOnce({ data: [], success: true })
      const call = setup()

      expect(body(await call('list_note_link_suggestions', { id: NOTE_ID, tz: 'UTC' }))).toEqual({
        data: [],
        success: true,
      })
      expect(suggestions.getNoteLinkSuggestions).toHaveBeenCalledWith('alice', NOTE_ID)

      vi.mocked(suggestions.getNoteLinkSuggestions).mockResolvedValueOnce({
        error: 'Journal entry not found',
        errorCode: 'not_found',
        success: false,
      })
      expect((await call('list_note_link_suggestions', { id: NOTE_ID })).isError).toBe(true)
    })

    test('refuses a filter beside an id', async () => {
      expect(
        await setup()('list_note_link_suggestions', { id: NOTE_ID, limit: 5, unlinked_only: false }),
      ).toEqual({
        content: [{ text: 'id does not take limit or unlinked_only.', type: 'text' }],
        isError: true,
      })
      expect(suggestions.getNoteLinkSuggestions).not.toHaveBeenCalled()
    })
  })
})
