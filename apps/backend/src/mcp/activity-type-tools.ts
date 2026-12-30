import {
  activityTypeCatalogQuerySchema,
  addActivityTypeDefinitionBodySchema,
  type ExerciseMuscleGroup,
  getMuscleGroupsToolSchema,
  getMuscleRecoveryToolSchema,
  getStrengthScoreToolSchema,
  itemValueAliasesQuerySchema,
  itemValueIdentityQuerySchema,
  mergeActivityTypeBodySchema,
  mergeItemValuesBodySchema,
  MUSCLE_GROUP_HISTORY_START_AFTER_END,
  MUSCLE_RECOVERY_HISTORY_MAX_POINTS,
  muscleGroupHistoryPeriod,
  type MuscleGroupHistoryQuery,
  muscleRecoveryHistoryPeriod,
  muscleRecoveryHistoryPeriodError,
  type MuscleRecoveryHistoryQuery,
  setItemValueIdentityBodySchema,
  strengthScoreHistoryPeriod,
  strengthScoreHistoryPeriodError,
  type StrengthScoreHistoryQuery,
  unmappedItemValuesQuerySchema,
  updateActivityTypeDefinitionBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import { getActivityTypeNames } from '../db/index.ts'
import {
  addActivityTypeDefinition,
  addCatalogFieldsToActivityType,
  deleteActivityTypeDefinition,
  listActivityTypeCatalog,
  listActivityTypeDefinitions,
  mergeActivityType,
  renameActivityTypeDefinition,
  updateActivityTypeDefinition,
} from '../services/activity-type-definitions.ts'
import { deleteAlias, listAliases, mergeItemValues } from '../services/item-value-aliases.ts'
import {
  clearItemValueIdentity,
  getItemValueIdentity,
  listUnmappedItemValues,
  setItemValueIdentity,
} from '../services/item-value-identities.ts'
import {
  queryMuscleGroupHistory,
  queryMuscleGroupOverview,
  queryMuscleRecovery,
  queryMuscleRecoveryHistory,
  queryStrengthScore,
  queryStrengthScoreHistory,
} from '../services/queries/index.ts'
import { errorResponse, jsonResponse, type McpServer, untakenParameters } from './helpers.ts'

export const registerActivityTypeTools = (server: McpServer, user: string) => {
  server.tool(
    'list_activity_types',
    'List all activity type definitions, built-in and custom, or only their names (`names_only`). Returns display metadata including name, display_name, display_category, color, icon and data_schema. `is_builtin` marks the types Aurboda seeds (the core sleep, exercise, meditation, nap and rest, every Health Connect exercise type under `exercise` such as `running`, `yoga` and `strength_training`, and the internal `calendar_event`, `music_scrobble`, `screentime` and `location_visit`): those cannot be deleted, renamed or merged away.',
    { names_only: z.boolean().optional().describe('true returns only the type names, without the metadata') },
    async ({ names_only }) =>
      jsonResponse(
        names_only
          ? { data: await getActivityTypeNames(user), success: true }
          : await listActivityTypeDefinitions(user),
      ),
  )

  server.tool(
    'list_activity_type_catalog',
    "List Aurboda's built-in activity types for things logged by hand (intake, meals and diet, health, symptoms, recovery, context), each with its fields. `in_use` says whether the user already has a type of that name, and `missing_fields` which catalogue fields that type of the user's lacks (add_activity_type_catalog_fields adds them). `variants` are names that are the type with a field value set, e.g. `beer` is `alcohol` with kind beer: log those as the type with that data rather than as a type of their own. A type not in use is added automatically the first time add_activity uses its name, or with add_activity_type given only the name. Check here before creating a custom type.",
    { ...activityTypeCatalogQuerySchema.shape },
    async ({ q }) => jsonResponse(await listActivityTypeCatalog(user, q)),
  )

  server.tool(
    'add_activity_type',
    'Create a custom activity type definition. The name must be snake_case (e.g. "sauna", "woodworking", "hot_bath"). Many types are built in (list_activity_types), and with a name from list_activity_type_catalog only `name` is needed: the catalogue fills in display name, category, icon and fields. A data_schema field of type `list` carries `item_fields` and holds an array of objects, e.g. the `sets` of a strength session (`exercise`, `weight`, `reps`, `time`).',
    { ...addActivityTypeDefinitionBodySchema.shape },
    async (params) => {
      const result = await addActivityTypeDefinition(user, params)
      if (!result.success) return errorResponse(result.error ?? 'Failed to create activity type')
      return jsonResponse(result.data)
    },
  )

  server.tool(
    'add_activity_type_catalog_fields',
    'Add the built-in catalogue fields an existing activity type of a catalogue name does not have yet (`missing_fields` in list_activity_type_catalog). Fields the type already has are never changed.',
    { name: z.string().describe('Name of the activity type, a name from list_activity_type_catalog') },
    async ({ name }) => {
      const result = await addCatalogFieldsToActivityType(user, name)
      if (!result.success) return errorResponse(result.error ?? 'Failed to add catalogue fields')
      return jsonResponse(result.data)
    },
  )

  server.tool(
    'update_activity_type',
    'Update an activity type definition. Can modify display_name, display_category, color, icon and timers (its timers with sounds: count-in, start sound, interval bells, length, end sound, stop or keep counting; the list is replaced as a whole, so keep the ids of the timers kept) for both built-in and custom types. A data_schema field of type `list` carries `item_fields` and holds an array of objects, e.g. the `sets` of a strength session (`exercise`, `weight`, `reps`, `time`).',
    {
      name: z.string().describe('Name of the activity type to update'),
      ...updateActivityTypeDefinitionBodySchema.shape,
    },
    async ({ name, ...updates }) => {
      const result = await updateActivityTypeDefinition(user, name, updates)
      if (!result.success) return errorResponse(result.error ?? 'Failed to update activity type')
      return jsonResponse(result.data)
    },
  )

  server.tool(
    'delete_activity_type',
    'Delete a custom activity type definition. Built-in types (`is_builtin` in list_activity_types, e.g. `sleep`, `running` or `yoga`) cannot be deleted.',
    { name: z.string().describe('Name of the activity type to delete') },
    async ({ name }) => {
      const result = await deleteActivityTypeDefinition(user, name)
      if (!result.success) return errorResponse(result.error ?? 'Failed to delete activity type')
      return jsonResponse({ deleted: true, name })
    },
  )

  server.tool(
    'rename_activity_type',
    "Rename a custom activity type's snake_case identifier. Updates all activities and deduction rules that reference the old name. Built-in types (`is_builtin` in list_activity_types) cannot be renamed, and no type can be renamed to a built-in type's name.",
    {
      name: z.string().describe('Current name of the activity type to rename'),
      new_name: z
        .string()
        .regex(/^[a-z][a-z0-9_]*$/)
        .describe('New snake_case name'),
    },
    async ({ name, new_name }) => {
      const result = await renameActivityTypeDefinition(user, name, new_name)
      if (!result.success) return errorResponse(result.error ?? 'Failed to rename activity type')
      return jsonResponse(result)
    },
  )

  server.tool(
    'merge_activity_type',
    "Merge a custom activity type into another activity type (built-in or custom). All activities are reassigned, aliases are merged, deduction rules are updated, and the source custom type definition is deleted. Built-in types (`is_builtin` in list_activity_types) cannot be used as the source. `set_data` gives every moved activity a field value it lacks, e.g. merging `beer` into `alcohol` with `{ kind: 'beer' }`; the target may be a built-in catalogue type not used yet, and a target of a catalogue name that lacks the field gets it from the catalogue.",
    {
      set_data: mergeActivityTypeBodySchema.shape.set_data,
      source: z.string().describe('Name of the custom activity type to merge away'),
      target: z.string().describe('Name of the target activity type to merge into'),
    },
    async ({ set_data, source, target }) => {
      const result = await mergeActivityType(user, source, target, set_data)
      if (!result.success) return errorResponse(result.error ?? 'Failed to merge activity type')
      return jsonResponse(result)
    },
  )

  server.tool(
    'merge_item_values',
    'Merge one value of a categorical item path (e.g. the exercise of a strength set, field "sets.exercise") into another: every item with the source value, in the activity type and its subtypes, is rewritten to the target value, and the source becomes an alias of the target, so later writes of that item path (Gravl imports, add_activity, update_activity) carrying the source are stored as the target. Values compare trimmed and case-insensitively; a source differing from the target only in spelling is rewritten without keeping an alias. Returns the number of activities updated and the alias kept.',
    {
      activity_type: z.string().describe('Activity type whose item path to merge in'),
      ...mergeItemValuesBodySchema.shape,
    },
    async ({ activity_type, ...body }) => {
      const result = await mergeItemValues(user, activity_type, body)
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result.data)
    },
  )

  server.tool(
    'list_item_value_aliases',
    'List the aliases of a categorical item path (e.g. "sets.exercise"): each maps a spelling merged away to the value it is stored as on later writes of that item path, whatever the activity type.',
    {
      activity_type: z.string().describe('Activity type the item path belongs to'),
      ...itemValueAliasesQuerySchema.shape,
    },
    async ({ activity_type, field }) => {
      const result = await listAliases(user, activity_type, field)
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result.data)
    },
  )

  server.tool(
    'delete_item_value_alias',
    'Delete an item value alias by id. Data already rewritten by the merge stays as it is; only later writes stop being mapped.',
    { id: z.string().uuid().describe('Alias id') },
    async ({ id }) => {
      const result = await deleteAlias(user, id)
      if (!result.success) return errorResponse(result.error ?? 'Failed to delete alias')
      return jsonResponse({ deleted: true, id })
    },
  )

  server.tool(
    'get_item_value_identity',
    'Look up which entry of the built-in exercise catalogue a logged name of a catalogue-backed item path (e.g. "sets.exercise") stands for. state is `user` (the user mapped it), `catalog` (it equals a catalogue name or alias), `dismissed` (the user said it is not in the catalogue) or `unmapped`. Also lists the other logged names that resolve to the same entry. The name need not be logged yet.',
    {
      activity_type: z.string().describe('Activity type the item path belongs to, e.g. strength_training'),
      ...itemValueIdentityQuerySchema.shape,
    },
    async ({ activity_type, field, value }) => {
      const result = await getItemValueIdentity(user, activity_type, field, value)
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result.data)
    },
  )

  server.tool(
    'set_item_value_identity',
    'Map a logged exercise name to an entry of the built-in exercise catalogue (a key from search_exercise_catalog), or dismiss it as not in the catalogue with key null. Replaces the earlier decision for the name; no activity is rewritten, the identity sits on the name. Returns the name as it now resolves.',
    {
      activity_type: z.string().describe('Activity type the item path belongs to, e.g. strength_training'),
      ...setItemValueIdentityBodySchema.shape,
    },
    async ({ activity_type, ...body }) => {
      const result = await setItemValueIdentity(user, activity_type, body)
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result.data)
    },
  )

  server.tool(
    'clear_item_value_identity',
    "Remove the user's mapping or dismissal of a logged exercise name, so it resolves against the catalogue automatically again.",
    {
      activity_type: z.string().describe('Activity type the item path belongs to, e.g. strength_training'),
      ...itemValueIdentityQuerySchema.shape,
    },
    async ({ activity_type, field, value }) => {
      const result = await clearItemValueIdentity(user, activity_type, field, value)
      if (!result.success) return errorResponse(result.error ?? 'Failed to clear identity')
      return jsonResponse({ cleared: true, field, value })
    },
  )

  server.tool(
    'list_unmapped_item_values',
    'List the logged exercise names that match no entry of the built-in catalogue, with suggested entries. Leaves out names the user mapped or dismissed; most used first, each with up to three suggestions to pass to set_item_value_identity. Paged by limit (default 50, max 200) and offset; total counts every unmapped name.',
    {
      activity_type: z.string().describe('Activity type the item path belongs to, e.g. strength_training'),
      ...unmappedItemValuesQuerySchema.shape,
    },
    async ({ activity_type, field, limit, offset }) => {
      const result = await listUnmappedItemValues(user, activity_type, field, { limit, offset })
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result.data)
    },
  )

  const muscleGroupHistory = async (
    activity_type: string,
    muscle_group: ExerciseMuscleGroup,
    { field, ...query }: MuscleGroupHistoryQuery,
  ) => {
    const period = muscleGroupHistoryPeriod(query)
    if (period.start.getTime() >= period.end.getTime()) {
      return errorResponse(MUSCLE_GROUP_HISTORY_START_AFTER_END)
    }
    const result = await queryMuscleGroupHistory(user, activity_type, field, muscle_group, period)
    if (!result.success) return errorResponse(result.error)
    return jsonResponse(result.data)
  }

  server.tool(
    'get_muscle_groups',
    `List when each muscle group was last trained, or get one group's history over a period (\`muscle_group\`).
- Without muscle_group: every muscle group of the exercise catalogue with the start of the latest session of the activity type (or its subtypes) in which an exercise of the catalogue-backed item path (sets.exercise) trained it, null when never. An exercise trains a group when its catalogue entry recruits a muscle in it.
- With muscle_group, from start to end: its totals (set_count, volume, total_reps), every exercise ever logged for the activity type that trains it (with its catalogue entry, recruitment weight, measures and session count in the period, and when last done; most sets in the period first) and the sessions in the period that trained it, newest first.
Each set counts by the exercise's recruitment weight for the group (bench press: 1 set for the chest, 0.5 for the shoulders). For a group's sets per week use query_chart_data with filter_field="sets.exercise.muscle_group", filter_value set to the group, measure="set_count", aggregation="sum", bucket_size="1w". For a weekly target on a group, a measure goal (update_user_settings goals) takes the same filter_field and filter_value.`,
    {
      activity_type: z.string().describe('Activity type the item path belongs to, e.g. strength_training'),
      ...getMuscleGroupsToolSchema.shape,
    },
    async ({ activity_type, end, field, muscle_group, start }) => {
      if (muscle_group !== undefined) {
        return muscleGroupHistory(activity_type, muscle_group, { end, field, start })
      }
      const untaken = untakenParameters('A list of muscle groups', { end, start }, [])
      if (untaken) return errorResponse(untaken)
      const result = await queryMuscleGroupOverview(user, activity_type, field)
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result.data)
    },
  )

  const muscleRecoveryHistory = async (
    activity_type: string,
    { field, ...query }: MuscleRecoveryHistoryQuery,
  ) => {
    const period = muscleRecoveryHistoryPeriod(query)
    const error = muscleRecoveryHistoryPeriodError(period)
    if (error !== undefined) return errorResponse(error)
    const result = await queryMuscleRecoveryHistory(user, activity_type, field, period)
    if (!result.success) return errorResponse(result.error)
    return jsonResponse(result.data)
  }

  server.tool(
    'get_muscle_recovery',
    `Get how recovered each muscle group is at a moment, to plan the next workout, or over a period.
- What it says: recovery 100 is fully recovered, 80 and above is ready to train, lower means the group is still tired from recent sessions. It is a model, not a measurement: every working set (warm-ups excluded) of an exercise of the catalogue-backed item path (sets.exercise) matched to the exercise catalogue, in sessions of the activity type (or its subtypes) started in the 10 days up to the moment, adds 0.1 × the exercise's recruitment weight for the group × an effort factor (1.2 at failure, RPE 9+ or RIR 1 or less; 0.7 at RPE 6 or less or RIR 4+; else 1), and that fatigue halves every half_life_hours (36 for chest, back, quadriceps, hamstrings and glutes, 24 for the rest) from the end of the session; recovery is 100 × (1 − fatigue). It only knows the strength sets logged, not running or other training, sleep or soreness.
- moment (default): at \`at\` (ISO 8601; defaults to now). \`ready_at\` says when a group will reach 80 if nothing more is trained (null when it already has), and \`sources\` lists the sessions that still tire it. A later \`at\` (for instance tomorrow morning) gives the recovery expected then. Use search_exercise_catalog with \`muscle\` to find exercises for the groups that are ready.
- history: the recovery of every muscle group at end and every step_hours (1 to 24, default 6) before it down to start, oldest first; end defaults to now and may lie ahead to show the recovery to come, start defaults to 14 days before end, at most ${MUSCLE_RECOVERY_HISTORY_MAX_POINTS} points.`,
    {
      activity_type: z.string().describe('Activity type the item path belongs to, e.g. strength_training'),
      ...getMuscleRecoveryToolSchema.shape,
    },
    async ({ activity_type, field, view = 'moment', ...given }) => {
      const problem = untakenParameters(
        `view "${view}"`,
        given,
        view === 'history' ? ['end', 'start', 'step_hours'] : ['at'],
      )
      if (problem) return errorResponse(problem)
      const { at, ...period } = given
      if (view === 'history') return muscleRecoveryHistory(activity_type, { field, ...period })
      const result = await queryMuscleRecovery(
        user,
        activity_type,
        field,
        at === undefined ? new Date() : new Date(at),
      )
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result.data)
    },
  )

  const strengthScoreHistory = async (
    activity_type: string,
    { field, ...query }: StrengthScoreHistoryQuery,
  ) => {
    const period = strengthScoreHistoryPeriod(query)
    const error = strengthScoreHistoryPeriodError(period)
    if (error !== undefined) return errorResponse(error)
    const result = await queryStrengthScoreHistory(user, activity_type, field, period)
    if (!result.success) return errorResponse(result.error)
    return jsonResponse(result.data)
  }

  server.tool(
    'get_strength_score',
    `Get the strength score of the activity type (or its subtypes) at a moment or over a period.
- How it is scored: for every reference lift (barbell bench press, back squat, dumbbell curl, ...) the best estimated one-rep max (Epley: weight × (1 + reps / 30)) of its working sets with a weight (reps above 12 count as 12) in the 90 days up to the moment is scored against a reference that depends on sex and bodyweight: 100 points is a solid recreational lifter. Dumbbell lifts count the weight of one dumbbell, as logged. A muscle group's score (chest, shoulders, back, biceps, triceps, quadriceps, hamstrings, glutes) is the mean of its best 3 lift scores, the overall score the mean of the group scores. Only exercises of the catalogue-backed item path (sets.exercise) matched to the exercise catalogue count. \`missing\` lists what the user has not given (\`sex\` in the user settings, \`bodyweight\` as any value of the weight metric).
- moment (default): at \`at\` (ISO 8601; defaults to now). Each lift gives its best set and when it leaves the window (expires_at). When something is missing every score is null but the best sets are still listed.
- history: the overall score and each muscle group's at end and every step_days (1 to 31, default 7) before it down to start, oldest first; end defaults to now, start to 365 days before end, at most 500 points. Each point looks back over its own 90 days, so a lift's best set counts for 90 days and then drops out. No points when something is missing.`,
    {
      activity_type: z.string().describe('Activity type the item path belongs to, e.g. strength_training'),
      ...getStrengthScoreToolSchema.shape,
    },
    async ({ activity_type, field, view = 'moment', ...given }) => {
      const problem = untakenParameters(
        `view "${view}"`,
        given,
        view === 'history' ? ['end', 'start', 'step_days'] : ['at'],
      )
      if (problem) return errorResponse(problem)
      const { at, ...period } = given
      if (view === 'history') return strengthScoreHistory(activity_type, { field, ...period })
      const result = await queryStrengthScore(
        user,
        activity_type,
        field,
        at === undefined ? new Date() : new Date(at),
      )
      if (!result.success) return errorResponse(result.error)
      return jsonResponse(result.data)
    },
  )
}
