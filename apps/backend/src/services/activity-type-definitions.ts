import type {
  ActivityTypeCatalogResult,
  ActivityTypeDefinition,
  AddActivityTypeDefinitionBody,
  DataSchemaDefinition,
  StoredActivityTypeCatalog,
  StoredActivityTypeCatalogEntry,
  TimerInput,
} from '@aurboda/api-spec'

import {
  adoptCatalogActivityType,
  deleteActivityTypeDefinition as dbDelete,
  ensureActivityType,
  getActivityTypeDefinition as dbGet,
  getActivityTypeDefinitions as dbList,
  getUserSettings,
  insertActivityTypeDefinition as dbInsert,
  mergeActivityTypeDefinition as dbMerge,
  renameActivityTypeDefinition as dbRename,
  updateActivityTypeDefinition as dbUpdate,
  upsertUserSettings,
} from '../db/index.ts'
import {
  catalogVariantHint,
  getCatalogActivityType,
  loadActivityTypeCatalog,
  missingCatalogFields,
  searchActivityTypeCatalog,
  toActivityTypeCatalogEntry,
} from './activity-type-catalog.ts'
import { validatePartialActivityData } from './data-schema-validation.ts'
import { mergedActivityIcons, renamedActivityIcons } from './item-icons.ts'
import { trackWorkoutTypeChanges } from './training-load/dirty.ts'

export interface ActivityTypeDefinitionResult {
  success: boolean
  data?: ActivityTypeDefinition
  error?: string
}

const isBuiltin = async (user: string, name: string): Promise<boolean> =>
  (await dbGet(user, name))?.is_builtin === true

export const listActivityTypeDefinitions = async (user: string): Promise<ActivityTypeDefinition[]> =>
  dbList(user)

/** A catalogue type takes every field the caller leaves out from its catalogue definition. */
export const addActivityTypeDefinition = (
  user: string,
  input: AddActivityTypeDefinitionBody,
  catalog: StoredActivityTypeCatalog = loadActivityTypeCatalog(),
): Promise<ActivityTypeDefinitionResult> =>
  trackWorkoutTypeChanges(user, () => addDefinition(user, input, catalog))

const addDefinition = async (
  user: string,
  { separate_type, ...input }: AddActivityTypeDefinitionBody,
  catalog: StoredActivityTypeCatalog,
): Promise<ActivityTypeDefinitionResult> => {
  const existing = await dbGet(user, input.name)
  if (existing?.is_builtin) {
    return { error: `"${input.name}" is a built-in activity type and cannot be recreated`, success: false }
  }
  if (existing) {
    return { error: `Activity type "${input.name}" already exists`, success: false }
  }

  const entry = getCatalogActivityType(catalog, input.name)
  if (!entry) {
    const hint = separate_type === true ? undefined : catalogVariantHint(catalog, input.name)
    if (hint) {
      return { error: `${hint} Pass separate_type: true to create a separate type anyway.`, success: false }
    }
    const { display_category, display_name } = input
    if (display_name === undefined || display_category === undefined) {
      return {
        error:
          'display_name and display_category are required for a type that is not in the built-in catalogue',
        success: false,
      }
    }
    return { data: await dbInsert(user, { ...input, display_category, display_name }), success: true }
  }

  return { data: await insertFromCatalog(user, input, entry, catalog), success: true }
}

const insertFromCatalog = async (
  user: string,
  input: AddActivityTypeDefinitionBody,
  entry: StoredActivityTypeCatalogEntry,
  catalog: StoredActivityTypeCatalog,
): Promise<ActivityTypeDefinition> => {
  if (input.parent_type === undefined && entry.parent_type !== undefined) {
    await adoptCatalogActivityType(user, entry.parent_type, catalog)
  }
  return dbInsert(user, {
    ...input,
    aliases: [...new Set([...(input.aliases ?? []), ...entry.aliases])],
    color: input.color ?? entry.color,
    data_schema: input.data_schema ?? entry.data_schema,
    display_category: input.display_category ?? entry.display_category,
    display_name: input.display_name ?? entry.display_name,
    icon: input.icon ?? entry.icon,
    parent_type: input.parent_type ?? entry.parent_type,
  })
}

/**
 * The catalogue entries matching `q`, each marked with whether the user already has a type of that name and
 * which catalogue fields that type lacks.
 */
export const listActivityTypeCatalog = async (
  user: string,
  q?: string,
  catalog: StoredActivityTypeCatalog = loadActivityTypeCatalog(),
): Promise<ActivityTypeCatalogResult> => {
  const definitions = new Map((await dbList(user)).map((def) => [def.name, def]))
  return {
    entries: searchActivityTypeCatalog(catalog, q).map((entry) => {
      const def = definitions.get(entry.name)
      const missing = def ? missingCatalogFields(entry, def.data_schema).map((field) => field.name) : []
      return toActivityTypeCatalogEntry(entry, def !== undefined, missing)
    }),
    groups: catalog.groups,
    version: catalog.version,
  }
}

export const updateActivityTypeDefinition = async (
  user: string,
  name: string,
  updates: {
    display_name?: string
    display_category?: string
    color?: string
    icon?: string | null
    aliases?: string[]
    show_on_timeline?: boolean
    data_schema?: DataSchemaDefinition | null
    timers?: TimerInput[]
  },
): Promise<ActivityTypeDefinitionResult> => {
  const existing = await dbGet(user, name)
  if (!existing) {
    return { error: `Activity type "${name}" not found`, success: false }
  }

  const updated = await trackWorkoutTypeChanges(user, () => dbUpdate(user, name, updates))
  if (!updated) {
    return { error: 'Failed to update activity type definition', success: false }
  }

  return { data: updated, success: true }
}

/** Appends the catalogue fields the user's type of a catalogue name lacks; fields it has are never changed. */
export const addCatalogFieldsToActivityType = async (
  user: string,
  name: string,
  catalog: StoredActivityTypeCatalog = loadActivityTypeCatalog(),
): Promise<ActivityTypeDefinitionResult> => {
  const existing = await dbGet(user, name)
  if (!existing) return { error: `Activity type "${name}" not found`, success: false }

  const entry = getCatalogActivityType(catalog, name)
  if (!entry) return { error: `"${name}" is not a built-in catalogue type`, success: false }

  const missing = missingCatalogFields(entry, existing.data_schema)
  if (missing.length === 0) return { data: existing, success: true }

  const updated = await dbUpdate(user, name, {
    data_schema: { fields: [...(existing.data_schema?.fields ?? []), ...missing] },
  })
  if (!updated) return { error: 'Failed to update activity type definition', success: false }
  return { data: updated, success: true }
}

export const deleteActivityTypeDefinition = async (
  user: string,
  name: string,
): Promise<{ success: boolean; error?: string }> => {
  if (await isBuiltin(user, name)) {
    return { error: `Cannot delete built-in activity type "${name}"`, success: false }
  }

  const deleted = await trackWorkoutTypeChanges(user, () => dbDelete(user, name))
  if (!deleted) {
    return { error: `Activity type "${name}" not found`, success: false }
  }

  return { success: true }
}

export type RenameActivityTypeErrorCode = 'invalid' | 'not_found' | 'conflict'

export interface RenameActivityTypeResult {
  success: boolean
  error?: string
  error_code?: RenameActivityTypeErrorCode
  data?: ActivityTypeDefinition
  activities_updated?: number
  deduction_rules_updated?: number
}

const renameRefused = (error_code: RenameActivityTypeErrorCode, error: string): RenameActivityTypeResult => ({
  error,
  error_code,
  success: false,
})

/** Writes what `change` makes of the stored icons, under the settings lock; nothing when it changes none. */
const changeActivityIcons = async (
  user: string,
  change: (icons: Record<string, string>) => Record<string, string> | undefined,
): Promise<void> => {
  const icons = (await getUserSettings(user))?.item_icons
  if (!icons || !change(icons)) return
  await upsertUserSettings(user, (stored) => {
    const changed = stored.item_icons && change(stored.item_icons)
    return changed ? { item_icons: changed } : {}
  })
}

export const renameActivityTypeDefinition = async (
  user: string,
  oldName: string,
  newName: string,
): Promise<RenameActivityTypeResult> => {
  if (oldName === newName) return renameRefused('invalid', 'New name is the same as the current name.')

  const [source, target] = await Promise.all([dbGet(user, oldName), dbGet(user, newName)])
  if (source?.is_builtin) {
    return renameRefused('invalid', `Cannot rename built-in activity type "${oldName}".`)
  }
  if (target?.is_builtin) {
    return renameRefused('invalid', `Cannot rename to built-in activity type name "${newName}".`)
  }
  if (!source) return renameRefused('not_found', `Activity type "${oldName}" not found.`)
  if (target) return renameRefused('conflict', `Activity type "${newName}" already exists.`)

  const result = await trackWorkoutTypeChanges(user, () => dbRename(user, oldName, newName), {
    from: oldName,
    to: newName,
  })
  // The checks above passed, so the type was renamed or deleted, or the name taken, meanwhile.
  if (!result) {
    return renameRefused('conflict', `Activity type "${oldName}" changed while renaming it; try again.`)
  }
  await changeActivityIcons(user, (icons) => renamedActivityIcons(icons, oldName, newName))

  return {
    activities_updated: result.activities_updated,
    data: result.definition,
    deduction_rules_updated: result.deduction_rules_updated,
    success: true,
  }
}

export interface MergeActivityTypeResult {
  success: boolean
  error?: string
  activities_data_set?: number
  activities_reassigned?: number
  deduction_rules_updated?: number
  target?: ActivityTypeDefinition
}

const setDataErrorFor = (
  setData: Record<string, unknown> | undefined,
  target: string,
  schema: DataSchemaDefinition | null | undefined,
): string | undefined => {
  if (!setData) return undefined
  const validation = validatePartialActivityData(setData, schema)
  return validation.valid
    ? undefined
    : `set_data is not valid for "${target}": ${(validation.errors ?? []).join('; ')}`
}

/**
 * The schema `setData` is checked against: the target's own, with the catalogue fields `setData` names that
 * the target lacks appended (the same object as the target's when there are none), or the catalogue entry's
 * for a target not adopted yet.
 */
const mergeTargetSchema = (
  targetDef: ActivityTypeDefinition | null,
  targetEntry: StoredActivityTypeCatalogEntry | undefined,
  setData: Record<string, unknown> | undefined,
): DataSchemaDefinition | null | undefined => {
  if (!targetDef) return targetEntry?.data_schema
  const borrowed =
    targetEntry && setData
      ? missingCatalogFields(targetEntry, targetDef.data_schema).filter((field) => field.name in setData)
      : []
  return borrowed.length === 0
    ? targetDef.data_schema
    : { fields: [...(targetDef.data_schema?.fields ?? []), ...borrowed] }
}

/**
 * All activities are reassigned, aliases merged, deduction rules updated, source deleted. A target that is a
 * catalogue type not used yet is adopted first, and a target of a catalogue name gets the catalogue fields
 * `setData` names that it lacks. `setData` fills those fields on the moved activities that have no value
 * for them.
 */
export const mergeActivityType = (
  user: string,
  source: string,
  target: string,
  setData?: Record<string, unknown>,
  catalog: StoredActivityTypeCatalog = loadActivityTypeCatalog(),
): Promise<MergeActivityTypeResult> =>
  trackWorkoutTypeChanges(user, () => mergeType(user, source, target, setData, catalog), {
    from: source,
    to: target,
  })

const mergeType = async (
  user: string,
  source: string,
  target: string,
  setData: Record<string, unknown> | undefined,
  catalog: StoredActivityTypeCatalog,
): Promise<MergeActivityTypeResult> => {
  if (source === target) {
    return { error: 'Source and target cannot be the same activity type.', success: false }
  }

  const notFound = { error: `Activity type "${source}" or "${target}" not found.`, success: false }
  const sourceDef = await dbGet(user, source)
  if (!sourceDef) return notFound
  if (sourceDef.is_builtin) {
    return { error: `Cannot merge built-in activity type "${source}".`, success: false }
  }
  const targetDef = await dbGet(user, target)
  const targetEntry = getCatalogActivityType(catalog, target)
  if (!targetDef && !targetEntry) return notFound

  const data = setData && Object.keys(setData).length > 0 ? setData : undefined
  const schema = mergeTargetSchema(targetDef, targetEntry, data)
  const setDataError = setDataErrorFor(data, target, schema)
  if (setDataError) return { error: setDataError, success: false }
  if (!(await ensureActivityType(user, target, catalog))) return notFound
  if (
    targetDef &&
    schema !== targetDef.data_schema &&
    !(await dbUpdate(user, target, { data_schema: schema }))
  ) {
    return notFound
  }

  const result = await dbMerge(user, source, target, data)
  if (!result) return notFound
  await changeActivityIcons(user, (icons) => mergedActivityIcons(icons, source, target))

  return {
    activities_data_set: result.activities_data_set,
    activities_reassigned: result.activities_reassigned,
    deduction_rules_updated: result.deduction_rules_updated,
    success: true,
    target: result.target,
  }
}
