import {
  addNoteBodySchema,
  DELETED_NOTE_RETENTION_DAYS,
  dismissNoteLinkSuggestionBodySchema,
  isKnownTimezone,
  journalContextQuerySchema,
  mergeNoteTagsBodySchema,
  noteLinkSuggestionsPageQuerySchema,
  noteNeighborsQuerySchema,
  noteTagsListQuerySchema,
  searchNotesToolSchema,
  tzSchema,
  updateNoteBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import { dayKey } from '../services/day-keys.ts'
import { getJournalContext, withJournalContext, withJournalContexts } from '../services/journal-context.ts'
import {
  addNote,
  deleteNoteById,
  getJournalNeighbors,
  getNoteForUser,
  getNoteRevisionsById,
  getNotesForEntity,
  getNotesInRange,
  listDeletedNotes,
  listNoteTagsForUser,
  mergeNoteTags,
  restoreNoteById,
  searchNotesForUser,
  updateNote,
} from '../services/mutations.ts'
import {
  dismissNoteLinkSuggestion,
  getNoteLinkSuggestions,
  listNoteLinkSuggestionsPage,
} from '../services/note-link-suggestions.ts'
import { getUserTimezone } from '../services/settings.ts'
import { errorResponse, jsonResponse, type McpServer, tzJsonResponse, untakenParameters } from './helpers.ts'

const noteIdSchema = (what: string) => z.string().uuid().describe(`The ID of the note to ${what}`)

type NotesMode =
  | { chosen: string; name: 'deleted' | 'entity' | 'window'; takes: string[] }
  | { name: 'search'; takes?: undefined }

type NotesParams = Omit<z.output<typeof searchNotesToolSchema>, 'deleted' | 'tz'> & { tz: string }

const isInstant = (value: string | undefined): boolean => value?.includes('T') ?? false

/** Which list the parameters ask for, and those it takes besides `tz`; without `takes` the search checks them itself. */
const notesModeOf = ({
  deleted,
  entity_id,
  entity_type,
  from,
  to,
}: Partial<z.output<typeof searchNotesToolSchema>>): NotesMode => {
  if (deleted) return { chosen: 'deleted', name: 'deleted', takes: [] }
  if (entity_type !== undefined || entity_id !== undefined) {
    return { chosen: 'entity_type with entity_id', name: 'entity', takes: ['entity_type', 'entity_id'] }
  }
  if (isInstant(from) || isInstant(to)) {
    return {
      chosen: 'A window of instants',
      name: 'window',
      takes: ['from', 'to', 'include_context', 'needs_text'],
    }
  }
  return { name: 'search' }
}

export const registerNoteTools = (server: McpServer, user: string) => {
  server.tool(
    'add_note',
    'Add a comment or journal entry. Four shapes: (1) on an entity — entity_type "activity", "productivity", "report", "meal" or "metric" plus entity_id (for metrics entity_id is a composite key "<iso_time>|<metric>|<source>", e.g. "2024-01-15T10:30:00.000Z|heart_rate|oura"); (2) a reply — entity_type "note" with entity_id set to the comment being replied to (threads are one level deep, so replying to a reply re-anchors to its root); (3) a comment or journal entry about a moment — entity_type "time" with no entity_id, start_time required and end_time optional; (4) a journal entry for a whole day — entity_type "day" with no entity_id and no times, date (YYYY-MM-DD) required. start_time/end_time may only be given for "time" and date only for "day"; every other shape inherits its times from the entity. Optional title (not on a reply) and tags (lowercase words without "#"); #hashtags written in the content count as tags too. content may be empty only for "time" and "day" entries. A new journal entry ("time" or "day") answers with its pictures and recordings in `attachments`, empty until add_note_attachment adds one; a reply and a comment on an entity carry none. related (not on a reply) relates it to people, activities, meals, reports and check-ins without making it a comment on them: [{ entity_type: "person" | "activity" | "meal" | "report" | "check_in", entity_id }], at most 30.',
    { ...addNoteBodySchema.shape },
    async ({ entity_type, entity_id, content, start_time, end_time, date, title, tags, related }) => {
      const result = await addNote(user, {
        content,
        date,
        end_time,
        entity_id,
        entity_type,
        related,
        start_time,
        tags,
        title,
      })
      if (!result.success) {
        return errorResponse(result.error ?? 'Could not add note')
      }
      return jsonResponse(result)
    },
  )

  server.tool(
    'get_note',
    "Get one comment or journal entry by its ID: a thread root comes with its replies (oldest first) and, for a journal entry, its pictures and recordings and, when the user configured one, its context line (`context`, as get_journal_context): the user's own figures for the entry's day, such as metrics, trends, time since, the moon, training load and the weather. A reply comes on its own.",
    { id: noteIdSchema('get'), tz: tzSchema },
    async ({ id, tz }) => {
      if (!isKnownTimezone(tz)) return errorResponse(`Not an IANA timezone: ${tz}`)
      const result = await getNoteForUser(user, id)
      if (!result.success) return errorResponse(result.error ?? 'Note not found')
      const data = result.data && (await withJournalContext(user, result.data, tz))
      return tzJsonResponse({ ...result, data }, tz)
    },
  )

  server.tool(
    'get_journal_context',
    'Get the journal context line for a day: the figures the user configured in the journal_context setting (metric values, trends, days since an activity or date, the moon, the training load, the weather), computed for that calendar day; with `at` (a timed entry start) the weather is that of its hour. The same object a journal entry carries as `context` (get_note, or include_context on search_notes), for a day with or without an entry. Items without a value for the day are left out; items is empty when none are configured. Each item has a ready `text` (label + value + suffix) and a full `name`.',
    { ...journalContextQuerySchema.shape },
    async ({ at, date, tz: requestedTz }) => {
      const tz = requestedTz ?? (await getUserTimezone(user))
      const day = date ?? dayKey(at === undefined ? new Date() : new Date(at), tz)
      const context = await getJournalContext(user, day, tz, undefined, at)
      return jsonResponse({ data: context ?? { date: day, items: [] }, success: true })
    },
  )

  const commentsOnEntity = async ({ entity_id, entity_type, tz }: NotesParams) => {
    if (entity_type === undefined || entity_id === undefined) {
      return errorResponse('entity_type and entity_id go together.')
    }
    const data = await getNotesForEntity(user, entity_type, entity_id)
    return tzJsonResponse({ data, success: true }, tz)
  }

  const commentsInWindow = async ({ from, include_context, needs_text, to, tz }: NotesParams) => {
    if (from === undefined || to === undefined || !isInstant(from) || !isInstant(to)) {
      return errorResponse('Give from and to both as instants, or as dates.')
    }
    const notes = await getNotesInRange(user, new Date(from), new Date(to), tz, { needs_text })
    const data = include_context ? await withJournalContexts(user, notes, tz) : notes
    return tzJsonResponse({ data, success: true }, tz)
  }

  const journalPage = async (params: NotesParams) => {
    const found = await searchNotesForUser(user, params)
    if (!found.success) return errorResponse(found.error)
    const data = params.include_context ? await withJournalContexts(user, found.data, params.tz) : found.data
    return tzJsonResponse({ ...found, data }, params.tz)
  }

  server.tool(
    'search_notes',
    `Search and list journal entries and comments, newest first; or list the comments on one entity, those in a window of time, or the deleted ones. Replies are nested in \`replies\` (oldest first), never listed as comments of their own.
- Search: with no filter it lists the free-standing entries ("time" and "day" notes); entity_types adds comments on activities, meals and so on. q is a full-text search over title and content (a match in a reply returns its thread root); tags keeps entries carrying all the given tags; from/to are local dates; on_this_day lists entries from the same month and day in earlier years; related_type with related_id keeps entries related to that person, activity, meal, report or check-in (the way to list the entries related to a check-in). Page with next_cursor; total, on the first page (no cursor) only, counts the matching entries across every page.
- One entity: entity_type with entity_id lists all comments on it (activity, productivity record, report, meal, person or metric data point). For metrics, entity_id is a composite key: "<iso_time>|<metric>|<source>".
- A window: from and to as two instants (ISO 8601, e.g. 2024-01-15T00:00:00Z) list everything anchored between them at once, without pages: comments on entities, which inherit the entity's times, "time" entries, and "day" entries whose date is one of the window's local dates in tz. Of the other filters it takes only needs_text and include_context.
- Deleted: deleted: true lists the deleted comments and entries that can still be restored, newest deletion first, each with deleted_at and purge_at (when it is removed for good, ${DELETED_NOTE_RETENTION_DAYS} days after deletion), in UTC whatever tz is.
include_context adds each journal entry's context line (\`context\`, as get_note).`,
    { ...searchNotesToolSchema.shape },
    async ({ deleted, tz: requestedTz, ...given }) => {
      const mode = notesModeOf({ deleted, ...given })
      const untaken = mode.takes && untakenParameters(mode.chosen, given, mode.takes)
      if (untaken) return errorResponse(untaken)
      if (mode.name === 'deleted') return jsonResponse({ data: await listDeletedNotes(user), success: true })
      const params = { ...given, tz: requestedTz ?? (await getUserTimezone(user)) }
      if (mode.name === 'entity') return commentsOnEntity(params)
      return mode.name === 'window' ? commentsInWindow(params) : journalPage(params)
    },
  )

  server.tool(
    'get_note_neighbors',
    "The Journal entries just before (older, previous) and after (newer, next) one entry, in the Journal list's order: the free-standing timed and day entries, newest first by their time or day.",
    { id: z.string().uuid().describe('Journal entry (note) id'), ...noteNeighborsQuerySchema.shape },
    async ({ id, tz }) => {
      const neighbors = await getJournalNeighbors(user, id, tz)
      if (!neighbors) return errorResponse('Journal entry not found')
      const result = { data: neighbors, success: true }
      return tz ? tzJsonResponse(result, tz) : jsonResponse(result)
    },
  )

  server.tool(
    'list_note_link_suggestions',
    `Suggest what journal entries ("time" and "day" notes) could be related to and are not yet: a page of entries, newest first, or one entry by \`id\`.
- What is suggested: the people whose name is written in the entry's title or text (reason "name_in_text"; archived people are never suggested), for an entry written before noon the sleep that ended that morning ("night_sleep"), and the activities that started on its day ("same_day").
- A page: each entry with its excerpt, current links (related), updated_at and suggestions. Only entries with a suggestion are listed, so a page may hold fewer entries than limit, or none, while next_cursor is still set: keep paging until it is absent. unlinked_only (default true) leaves out entries already related to anything; from/to are local dates.
- One entry: only its suggestions, in the user's own time zone.
Suggestions only: nothing is linked. Show them to the user, and link only what they accept, with update_note (related = the existing links plus the accepted ones, since related replaces the list, and expected_updated_at = the entry's updated_at). Never change an entry's text to link it. dismiss_note_link_suggestion records the refused ones so the next pass skips them.`,
    {
      id: z.string().uuid().optional().describe('Only this journal entry (note). Takes nothing else with it'),
      ...noteLinkSuggestionsPageQuerySchema.shape,
    },
    async ({ id, ...params }) => {
      if (id !== undefined) {
        const { tz: _tz, ...given } = params
        const untaken = untakenParameters('id', given, [])
        if (untaken) return errorResponse(untaken)
        const found = await getNoteLinkSuggestions(user, id)
        return found.success ? jsonResponse(found) : errorResponse(found.error)
      }
      const result = await listNoteLinkSuggestionsPage(user, params)
      if (!result.success) return errorResponse(result.error)
      return params.tz ? tzJsonResponse(result, params.tz) : jsonResponse(result)
    },
  )

  server.tool(
    'dismiss_note_link_suggestion',
    'Stop suggesting a person or an activity for one journal entry, when the user has turned it down: list_note_link_suggestions leaves it out from then on. Links nothing and changes nothing else; dismissing twice is the same as once.',
    {
      id: z.string().uuid().describe('Journal entry (note) id'),
      ...dismissNoteLinkSuggestionBodySchema.shape,
    },
    async ({ id, ...input }) => {
      const result = await dismissNoteLinkSuggestion(user, id, input)
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result)
    },
  )

  server.tool(
    'list_note_tags',
    'List the tags used on journal entries and comments (explicit tags and #hashtags in the text), with how many notes carry each and when it was last used, most used first. entity_types narrows like search_notes (default: the free-standing journal entries).',
    { ...noteTagsListQuerySchema.shape },
    async (params) => {
      const result = await listNoteTagsForUser(user, params)
      if (!result.success) return errorResponse(result.error)
      return params.tz ? tzJsonResponse(result, params.tz) : jsonResponse(result)
    },
  )

  server.tool(
    'merge_note_tags',
    'Merge journal tags: every live note carrying a tag in from gets into instead — explicit tags are replaced and #from hashtags in the text are rewritten to #into (each rewritten text keeps a revision, see list_note_revisions). Renaming is a merge with one from. Answers how many notes changed, and how many were skipped because they were edited while it ran (merging again picks them up). dry_run: true answers how many notes would change and writes nothing — use it to tell the user before merging.',
    { ...mergeNoteTagsBodySchema.shape },
    async (params) => {
      const result = await mergeNoteTags(user, params)
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result)
    },
  )

  server.tool(
    'update_note',
    'Update a comment or journal entry by its ID: content, title (null clears it; not on a reply) and tags (replaces the explicit tags; #hashtags in the content stay tags). start_time/end_time can only be changed on a "time" entry, and date on a "day" one; giving a "time" entry a date makes it a "day" entry, and giving a "day" entry a start_time makes it a "time" one. Moving an entry moves its whole thread. Pass expected_updated_at (the updated_at you read) to refuse the change when the entry was edited elsewhere since: the error then carries the current entry. The replaced text is kept: see list_note_revisions. related replaces the people, activities, meals, reports and check-ins the entry is related to ([] removes them; absent leaves them; not on a reply); a change of links alone keeps no revision.',
    {
      id: noteIdSchema('update'),
      ...updateNoteBodySchema.shape,
    },
    async ({ id, ...fields }) => {
      const result = await updateNote(user, id, fields)
      if (result.errorCode === 'conflict' && result.data) {
        return errorResponse(`${result.error}. The current version:\n${JSON.stringify(result.data, null, 2)}`)
      }
      if (!result.success) {
        return errorResponse(result.error ?? 'Note not found')
      }
      return jsonResponse(result)
    },
  )

  server.tool(
    'delete_note',
    `Delete a comment or journal entry by its ID. Deleting a comment also deletes the replies in its thread. It can be restored with restore_note for ${DELETED_NOTE_RETENTION_DAYS} days (see search_notes with deleted: true), unless it held nothing to restore (no text, title, tags, attachments, links, replies or revisions), which removes it for good; purge: true removes it for good at once. The answer's purged says whether it can no longer be restored.`,
    {
      id: noteIdSchema('delete'),
      purge: z
        .boolean()
        .optional()
        .describe('true removes the comment and its replies for good at once, deleted or not'),
    },
    async ({ id, purge }) => {
      const result = await deleteNoteById(user, id, { purge: purge === true })
      return jsonResponse(result)
    },
  )

  server.tool(
    'restore_note',
    'Restore a deleted comment or journal entry by its ID, with the replies that were deleted with it. A reply whose thread root is deleted cannot be restored until the root is.',
    { id: noteIdSchema('restore') },
    async ({ id }) => {
      const result = await restoreNoteById(user, id)
      if (!result.success) return errorResponse(result.error ?? 'Note not found')
      return jsonResponse(result)
    },
  )

  server.tool(
    'list_note_revisions',
    "List a comment's earlier texts (content and title), newest first. Saves within a few minutes of each other keep one revision. To go back to one, update_note with its text.",
    { id: noteIdSchema('list the revisions of') },
    async ({ id }) => {
      const result = await getNoteRevisionsById(user, id)
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result)
    },
  )
}
