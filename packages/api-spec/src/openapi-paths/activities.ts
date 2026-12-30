import type { ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import {
  activityConflictErrorSchema,
  activityDetailResponseSchema,
  activityFullDetailQuerySchema,
  activityFullDetailResponseSchema,
  addActivityBodySchema,
  addActivityResponseSchema,
  deleteActivityResponseSchema,
  mergeActivitiesBodySchema,
  mergeActivitiesResponseSchema,
  nearbyActivitiesQuerySchema,
  nearbyActivitiesResponseSchema,
  resyncActivityDetailResponseSchema,
  runningActivitiesResponseSchema,
  startActivityBodySchema,
  stopActivityBodySchema,
  updateActivityBodySchema,
  updateActivityResponseSchema,
  uploadFitResponseSchema,
} from '../schemas/activities.ts'
import {
  activityFieldValuesQuerySchema,
  activityFieldValuesResponseSchema,
  activityItemHistoryQuerySchema,
  activityItemHistoryResponseSchema,
  activityNeighborsQuerySchema,
  activityNeighborsResponseSchema,
  activityRecordsQuerySchema,
  activityRecordsResponseSchema,
  activitySessionsQuerySchema,
  activitySessionsResponseSchema,
  activityTypeSummaryQuerySchema,
  activityTypeSummaryResponseSchema,
} from '../schemas/activity-sessions.ts'
import {
  activityTypeDefinitionResponseSchema,
  activityTypeDefinitionsResponseSchema,
  addActivityTypeDefinitionBodySchema,
  mergeActivityTypeBodySchema,
  mergeActivityTypeResponseSchema,
  renameActivityTypeBodySchema,
  renameActivityTypeResponseSchema,
  updateActivityTypeDefinitionBodySchema,
} from '../schemas/activity-type-definitions.ts'
import { baseResponseSchemaMeta } from '../schemas/common.ts'
import {
  clearExerciseTimerQuerySchema,
  clearExerciseTimerResponseSchema,
  exerciseTimerResponseSchema,
  exerciseTimersResponseSchema,
  setExerciseTimerBodySchema,
} from '../schemas/exercise-timers.ts'
import {
  itemValueAliasesQuerySchema,
  itemValueAliasesResponseSchema,
  mergeItemValuesBodySchema,
  mergeItemValuesResponseSchema,
} from '../schemas/item-value-aliases.ts'
import {
  setTrainingInstructionsBodySchema,
  trainingInstructionsResponseSchema,
} from '../schemas/training-instructions.ts'
import { errorResponse, unknownPeopleErrorResponse } from './responses.ts'

const resyncRefusal = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: resyncActivityDetailResponseSchema } },
  description,
})

const activityConflict = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: activityConflictErrorSchema } },
  description,
})

const activityIdPathSchema = z.object({ id: z.string().uuid().meta({ description: 'Activity ID' }) })

const activityViewIdPathSchema = z.object({
  id: z
    .string()
    .meta({ description: 'Activity ID; a merged:<id> prefix gives the merged cross-source view' }),
})

const activityTypeNamePathSchema = z.object({
  name: z.string().meta({ description: 'Activity type name, e.g. strength_training' }),
})

const itemValueAliasPathSchema = activityTypeNamePathSchema.extend({
  id: z.string().uuid().meta({ description: 'Alias ID' }),
})

export const paths: ZodOpenApiPathsObject = {
  '/activities': {
    post: {
      description:
        'Add an activity session (an exercise type such as yoga, running or strength_training, meditation, nap, rest, …). Structured fields go in `data`, who it was with in `people` (IDs from `GET /people`). activity_type may also be a built-in catalogue type not used yet (`GET /activity-type-catalog`), which is added on first use. A client-chosen `id` makes the create safe to retry: an activity with that id is answered unchanged, and one that was deleted is refused with 409 `activity_deleted`.',
      requestBody: { content: { 'application/json': { schema: addActivityBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: addActivityResponseSchema } },
          description: 'The added activity, or the one already stored under the given id',
        },
        400: unknownPeopleErrorResponse(
          'Invalid body or data, an unknown activity type or person, an end_time before start_time, or an unknown strength plan id',
        ),
        409: activityConflict('The given id names a deleted activity (`activity_deleted`)'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add activity',
      tags: ['Activities'],
    },
  },
  '/activities/merge': {
    post: {
      description:
        'Permanently merge 2+ activities of the same type into one. Creates a new merged activity spanning the full time range and soft-deletes the originals. Useful for fixing split activities, such as a run recorded as two separate activities.',
      requestBody: { content: { 'application/json': { schema: mergeActivitiesBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: mergeActivitiesResponseSchema } },
          description: 'The merged activity',
        },
        400: errorResponse('Invalid body, or activities that cannot be merged'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Merge activities',
      tags: ['Activities'],
    },
  },
  '/activities/running': {
    get: {
      description:
        'The running activities (timers): those with no end_time and `data.in_progress: true`, whatever their start, newest first, at most 50. A strength session logged live is one of them.',
      responses: {
        200: {
          content: { 'application/json': { schema: runningActivitiesResponseSchema } },
          description: 'The running activities',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List running activities',
      tags: ['Activities'],
    },
  },
  '/activities/start': {
    post: {
      description:
        "Start a timer: add an activity stored running (no end_time, `data.in_progress: true`) from start_time, by default now, until `POST /activities/{id}/stop`; `DELETE /activities/{id}` discards it. A running activity is not synced to Health Connect and not merged with others. A client-chosen `id` makes the start safe to retry: an activity with that id is answered unchanged, and one that was deleted is refused with 409 `activity_deleted`. With `timer_id`, one of the type's timers with sounds, the server writes `timer_id`, `planned_length_s` and `stops_at_length` into data; a timer that stops at its length is stopped by the server at start + length if no client has stopped it.",
      requestBody: { content: { 'application/json': { schema: startActivityBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: addActivityResponseSchema } },
          description: 'The started activity, or the one already stored under the given id',
        },
        400: unknownPeopleErrorResponse('Invalid body or data, or an unknown activity type, timer or person'),
        409: activityConflict('The given id names a deleted activity (`activity_deleted`)'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Start activity timer',
      tags: ['Activities'],
    },
  },
  '/activities/upload-fit': {
    post: {
      deprecated: true,
      description:
        'Deprecated: import activity files with an archive import of the source `activity_files` instead (POST /archive-imports), which also reads GPX and TCX, gzipped files and ZIPs, skips activities already in Aurboda and stores the GPS track. Add the activities of a FIT file (at most 10 MB), with the time series it records. `data` is the added activity, or a list of them when the file holds more than one.',
      requestBody: {
        content: {
          'multipart/form-data': {
            schema: z.object({
              fit_file: z.string().meta({ description: 'The FIT file', format: 'binary' }),
            }),
          },
        },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: uploadFitResponseSchema } },
          description: 'The added activities',
        },
        400: errorResponse(
          'No file uploaded, a file that is not a readable FIT file, or an activity it holds refused',
        ),
        413: errorResponse('The file is too large'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Upload FIT file',
      tags: ['Activities'],
    },
  },
  '/activities/{id}': {
    delete: {
      description:
        'Delete an activity by its ID (soft delete: `POST /activities/{id}/restore` brings it back).',
      requestParams: { path: activityIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteActivityResponseSchema } },
          description: 'Deleted',
        },
        404: errorResponse('Activity not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete activity',
      tags: ['Activities'],
    },
    get: {
      description:
        'Get one activity with its summary metrics, notes, people, journal entries, route, features and segment efforts, and the names of the deduction rules its data refers to. With a merged:<id> prefix the activity is shown merged with the activities of other sources it overlaps: their blended data over the full merged time range, and the source records. A deleted activity is returned with `deleted_at`.',
      requestParams: { path: activityViewIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityDetailResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('Activity not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get activity',
      tags: ['Activities'],
    },
    patch: {
      description:
        'Update an existing activity: activity_type, start_time, end_time, title, notes, data (merged with the existing data) and people (replaces who it was with; [] clears). Only provided fields are updated, and end_time must stay after start_time. Updating a synced activity stores an override of it.',
      requestBody: { content: { 'application/json': { schema: updateActivityBodySchema } } },
      requestParams: { path: activityIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: updateActivityResponseSchema } },
          description: 'The updated activity',
        },
        400: unknownPeopleErrorResponse(
          'Invalid body, an unknown person, an end_time before start_time, or an unknown strength plan id',
        ),
        404: errorResponse('Activity not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update activity',
      tags: ['Activities'],
    },
  },
  '/activities/{id}/full': {
    get: {
      description: `Deep-dive detail for one activity: summary metrics (distance, avg pace, avg cadence, avg power, avg ground contact time, body battery before/after, elevation gain/loss, HR zones), GPS trace, and per-metric time series. A merged:<id> prefix includes all overlapping cross-source data in the time window. \`metrics\` controls the time-series payload: omit it for summary and GPS only, pass \`all\` for every metric with data in the activity range, or a comma-separated list for specific metrics. \`has_track\` says whether \`GET /activities/{id}/track\` has a stored track for the activity.`,
      requestParams: { path: activityViewIdPathSchema, query: activityFullDetailQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityFullDetailResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
        404: errorResponse('Activity not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get activity detail',
      tags: ['Activities'],
    },
  },
  '/activities/{id}/item-history': {
    get: {
      description:
        "For one activity (plain or merged:<id>), its list items grouped by an item value such as the exercise of each set (field=sets.exercise): per value the items, their measures (volume, e1rm, max_weight, set_count, max_time, total_reps, max_reps), which of those are records against every earlier session with that value, the previous session with it, and per measure the decaying-best trend just before and after this session. Totals over the whole session. When the item field is backed by the exercise catalogue, muscle_groups splits the session's working sets per muscle group, each set weighted by the exercise's recruitment, most sets first.",
      requestParams: { path: activityViewIdPathSchema, query: activityItemHistoryQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityItemHistoryResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query: field must be an item path such as sets.exercise'),
        404: errorResponse('Activity not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get activity item history',
      tags: ['Activities'],
    },
  },
  '/activities/{id}/nearby': {
    get: {
      description:
        'Other activities of the same type that start within `hours` (default 6) before the activity’s start or after its end, for picking activities to merge with it. One that started earlier than that window is not included even if it overlaps.',
      requestParams: { path: activityIdPathSchema, query: nearbyActivitiesQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: nearbyActivitiesResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
        404: errorResponse('Activity not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get nearby activities',
      tags: ['Activities'],
    },
  },
  '/activities/{id}/neighbors': {
    get: {
      description:
        'The previous and next activity of the same type as a given activity (plain or merged:<id>), skipping its other merged sources. With same_field, only activities sharing its value of that data field (e.g. the same session_name).',
      requestParams: { path: activityViewIdPathSchema, query: activityNeighborsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityNeighborsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
        404: errorResponse('Activity not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get activity neighbors',
      tags: ['Activities'],
    },
  },
  '/activities/{id}/restore': {
    post: {
      description: 'Restore a soft-deleted activity by its ID.',
      requestParams: { path: activityIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Restored',
        },
        404: errorResponse('Activity not found or not deleted'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Restore activity',
      tags: ['Activities'],
    },
  },
  '/activities/{id}/resync-detail': {
    post: {
      description:
        "Fetch one activity's Garmin detail (per-second metrics, GPS track) again, through the Garmin Connect login or a Personal API key that Garmin accepts; Connect with Garmin only receives what Garmin sends, so it cannot. The activity, or a source merged with it, must carry a Garmin activity id. Answers the number of points synced, or why it could not.",
      requestParams: { path: activityViewIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: resyncActivityDetailResponseSchema } },
          description: 'The detail was synced',
        },
        400: resyncRefusal('No Garmin activity ID found in the activity or its merged sources'),
        404: resyncRefusal('Activity not found, or Garmin has no activity file for it'),
        409: resyncRefusal('Not connected to Garmin in a way that can fetch an activity again'),
        501: resyncRefusal('Garmin sync not configured on this server'),
        502: resyncRefusal('Garmin did not return the activity; the audit log has the reason'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Re-sync Garmin activity detail',
      tags: ['Activities'],
    },
  },
  '/activities/{id}/stop': {
    post: {
      description:
        'Stop a running activity: set its end_time (by default now, never before its start), merge `data` into its data and set `data.in_progress` false, after which it syncs to Health Connect like any other. Safe to retry: an activity already stopped is answered unchanged.',
      requestBody: { content: { 'application/json': { schema: stopActivityBodySchema } } },
      requestParams: { path: activityIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: updateActivityResponseSchema } },
          description: 'The stopped activity',
        },
        400: errorResponse('Invalid body or data'),
        404: errorResponse('Activity not found, or deleted'),
        409: activityConflict('The activity is a point in time, not a timer (`not_running`)'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Stop activity timer',
      tags: ['Activities'],
    },
  },
  '/activity-types': {
    get: {
      description:
        'List all activity type definitions, built-in and custom, with display metadata: name, display_name, display_category, color, icon and data_schema. `is_builtin` marks the types Aurboda seeds (the core sleep, exercise, meditation, nap and rest, every Health Connect exercise type under `exercise` such as `running`, `yoga` and `strength_training`, and the internal `calendar_event`, `music_scrobble`, `screentime` and `location_visit`): those cannot be deleted, renamed or merged away.',
      responses: {
        200: {
          content: { 'application/json': { schema: activityTypeDefinitionsResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List activity types',
      tags: ['Activities'],
    },
    post: {
      description:
        'Create a custom activity type definition. The name must be snake_case (e.g. "sauna", "woodworking", "hot_bath"). With a name from the built-in catalogue (`GET /activity-type-catalog`) only `name` is needed: the catalogue fills in display name, category, icon and fields. A data_schema field of type `list` carries `item_fields` and holds an array of objects, e.g. the `sets` of a strength session (`exercise`, `weight`, `reps`, `time`).',
      requestBody: { content: { 'application/json': { schema: addActivityTypeDefinitionBodySchema } } },
      responses: {
        201: {
          content: { 'application/json': { schema: activityTypeDefinitionResponseSchema } },
          description: 'The created activity type',
        },
        400: errorResponse(
          'Invalid body, a name already in use, the name of a catalogue variant (unless separate_type), a type not in the catalogue without display_name and display_category, or a parent_type that does not exist or is the type itself',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add activity type',
      tags: ['Activities'],
    },
  },
  '/activity-types/merge': {
    post: {
      description:
        "Merge a custom activity type into another activity type (built-in or custom). All activities are reassigned, aliases are merged, deduction rules are updated, and the source custom type definition is deleted. Built-in types cannot be the source. `set_data` gives every moved activity a field value it lacks, e.g. merging `beer` into `alcohol` with `{ kind: 'beer' }`; the target may be a built-in catalogue type not used yet, and a target of a catalogue name that lacks the field gets it from the catalogue.",
      requestBody: { content: { 'application/json': { schema: mergeActivityTypeBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: mergeActivityTypeResponseSchema } },
          description: 'Merged',
        },
        400: errorResponse(
          'Invalid body, the same source and target, a built-in source, or set_data the target cannot take',
        ),
        404: errorResponse('Source or target activity type not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Merge activity type',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}': {
    delete: {
      description:
        'Delete a custom activity type definition. Built-in types (`is_builtin`, e.g. `sleep`, `running` or `yoga`) cannot be deleted.',
      requestParams: { path: activityTypeNamePathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Deleted',
        },
        400: errorResponse('A built-in activity type'),
        404: errorResponse('Activity type not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete activity type',
      tags: ['Activities'],
    },
    patch: {
      description:
        'Update an activity type definition: display_name, display_category, color, icon, data_schema and timers (the timers with sounds, replaced as a whole list), for built-in and custom types alike. A data_schema field of type `list` carries `item_fields` and holds an array of objects, e.g. the `sets` of a strength session (`exercise`, `weight`, `reps`, `time`).',
      requestBody: { content: { 'application/json': { schema: updateActivityTypeDefinitionBodySchema } } },
      requestParams: { path: activityTypeNamePathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityTypeDefinitionResponseSchema } },
          description: 'The updated activity type',
        },
        400: errorResponse(
          'Invalid body, or a parent_type that does not exist, is the type itself or would create a cycle',
        ),
        404: errorResponse('Activity type not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update activity type',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/catalog-fields': {
    post: {
      description:
        'Add the built-in catalogue fields an existing activity type of a catalogue name does not have yet (`missing_fields` in `GET /activity-type-catalog`). Fields the type already has are never changed.',
      requestParams: { path: activityTypeNamePathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityTypeDefinitionResponseSchema } },
          description: 'The activity type with the added fields',
        },
        400: errorResponse('Not a name from the built-in catalogue'),
        404: errorResponse('Activity type not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add catalogue fields to activity type',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/field-values': {
    get: {
      description:
        'The values a data field (e.g. session_name) has taken across an activity type and its subtypes, most recently used first, with how often each was used: for reusing an existing value when filling the field instead of spelling a new variant. field may be an item path such as sets.exercise: the values of that key across the list items, compared trimmed and case-insensitively, spelled as most recently used, counted per session. For a catalogue-backed item path (sets.exercise) each value also carries catalog_key and state (user, catalog, dismissed or unmapped), and the result carries catalog and catalog_version.',
      requestParams: { path: activityTypeNamePathSchema, query: activityFieldValuesQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityFieldValuesResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List activity field values',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/item-values/aliases': {
    get: {
      description:
        'List the aliases of a categorical item path (e.g. sets.exercise): each maps a spelling merged away to the value it is stored as on later writes of that item path, whatever the activity type.',
      requestParams: { path: activityTypeNamePathSchema, query: itemValueAliasesQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: itemValueAliasesResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query, or not a categorical item field of the activity type'),
        404: errorResponse('Activity type not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List item value aliases',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/item-values/aliases/{id}': {
    delete: {
      description:
        'Delete an item value alias by ID: an alias of one of the categorical item paths of the activity type `{name}`. Data already rewritten by the merge stays as it is; only later writes stop being mapped.',
      requestParams: { path: itemValueAliasPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Deleted',
        },
        404: errorResponse('Alias not found, or not an alias of an item path of this activity type'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete item value alias',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/item-values/merge': {
    post: {
      description:
        'Merge one value of a categorical item path (e.g. the exercise of a strength set, field "sets.exercise") into another: every item with the source value, in the activity type and its subtypes, is rewritten to the target value, and the source becomes an alias of the target, so later writes of that item path carrying the source are stored as the target. Values compare trimmed and case-insensitively; a source differing from the target only in spelling is rewritten without keeping an alias. Returns the number of activities updated and the alias kept.',
      requestBody: { content: { 'application/json': { schema: mergeItemValuesBodySchema } } },
      requestParams: { path: activityTypeNamePathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: mergeItemValuesResponseSchema } },
          description: 'Merged',
        },
        400: errorResponse(
          'Invalid body, the same source and target, or not a categorical item field of the activity type',
        ),
        404: errorResponse('Activity type not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Merge item values',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/records': {
    get: {
      description:
        'The best value of each record measure (e1rm, max_weight, max_time, max_reps) for one activity type, optionally one item value such as sets.exercise = Bench Press, with the date and set that reached it and the session it was reached in. filter_field + filter_value narrow to one value ("(none)" for sessions without one); start and end limit it to sessions in that range, all time when omitted.',
      requestParams: { path: activityTypeNamePathSchema, query: activityRecordsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityRecordsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get activity records',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/rename': {
    post: {
      description:
        "Rename a custom activity type's snake_case identifier. Updates all activities and deduction rules that refer to the old name. Built-in types cannot be renamed, and no type can be renamed to a built-in type's name.",
      requestBody: { content: { 'application/json': { schema: renameActivityTypeBodySchema } } },
      requestParams: { path: activityTypeNamePathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: renameActivityTypeResponseSchema } },
          description: 'Renamed',
        },
        400: errorResponse('Invalid body, the same name, a built-in type, or the name of a built-in type'),
        404: errorResponse('Activity type not found'),
        409: errorResponse('The new name is already in use, or the type changed while it was renamed'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Rename activity type',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/sessions': {
    get: {
      description:
        'Sessions of one activity type (descendant types included), newest first, each with duration, avg/max HR, HR-zone seconds and the five-number summary of its HR samples, plus the values of the type\'s data_schema fields. group_by (a data field, typically a categorical one such as session_name) also gives one group per value: count, last done, duration range, median avg HR, max HR, summed zone seconds and the pooled HR distribution. group_by=place groups by the named location each session happened at. group_by and filter_field also take an item path into a list field, such as sets.exercise, giving one group per item value with the members\' measures for that value combined. filter_field + filter_value narrow to one value ("(none)" for sessions without one). category filters to runs carrying that run category. Omit start for all time.',
      requestParams: { path: activityTypeNamePathSchema, query: activitySessionsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activitySessionsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Query activity sessions',
      tags: ['Activities'],
    },
  },
  '/activity-types/{name}/summary': {
    get: {
      description:
        'Roll-up of one activity type (descendants included) over a time range: session count, total duration, total distance, best pace and average speed where the sessions carry distance, and for sleep the average night, the best night and the average minutes per stage. filter_field + filter_value narrow to sessions whose field (or an item path such as sets.exercise) has that value.',
      requestParams: { path: activityTypeNamePathSchema, query: activityTypeSummaryQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: activityTypeSummaryResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get activity type summary',
      tags: ['Activities'],
    },
  },
  '/exercise-timers': {
    delete: {
      description:
        "Clear an exercise's own hold timer, so it uses the default hold timer of the strength settings (`strength_hold_timer`) again. The name is matched ignoring case and surrounding spaces; `cleared` is false when it had none.",
      requestParams: { query: clearExerciseTimerQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: clearExerciseTimerResponseSchema } },
          description: 'The exercise uses the default hold timer',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Clear an exercise timer',
      tags: ['Activities'],
    },
    get: {
      description:
        'The exercises that have a hold timer of their own, by name. An exercise not listed uses the default hold timer of the strength settings (`strength_hold_timer`). A timer gives a hold its count-in and sounds; the goal of a hold comes from the set, so `length_s` and `at_length` are not used.',
      responses: {
        200: {
          content: { 'application/json': { schema: exerciseTimersResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List exercise timers',
      tags: ['Activities'],
    },
    put: {
      description:
        "Set an exercise's own hold timer, replacing the one it had. The exercise is the logged name, matched ignoring case and surrounding spaces; the timer is stored under the spelling given. When two exercise names are merged, the target keeps its timer or takes the source's.",
      requestBody: { content: { 'application/json': { schema: setExerciseTimerBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: exerciseTimerResponseSchema } },
          description: 'The stored timer',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Set an exercise timer',
      tags: ['Activities'],
    },
  },
  '/training-instructions': {
    get: {
      description:
        "The user's training instructions: the text they write once for anyone planning their training (goals, split, equipment at hand, injuries to work around). An assistant reads it before planning a workout. It is private: never shared or federated. `text` is empty and `updated_at` null when none are written.",
      responses: {
        200: {
          content: { 'application/json': { schema: trainingInstructionsResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get training instructions',
      tags: ['Activities'],
    },
    put: {
      description:
        "Replace the user's training instructions with `text`; an empty or blank text clears them. The text is private: never shared or federated. An assistant reads it before planning a workout.",
      requestBody: { content: { 'application/json': { schema: setTrainingInstructionsBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: trainingInstructionsResponseSchema } },
          description: 'The stored instructions',
        },
        400: errorResponse('Invalid body or a text over 10000 characters'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Set training instructions',
      tags: ['Activities'],
    },
  },
}
