import type { ActivityTypeDefinition } from '../../state/api'

import { ACTIVITY_FALLBACK_COLOR } from '../../theme'
import { toDisplayName } from '../../utils/displayName'

export interface TypeSettings {
  color: string
  display_category: string
  display_name: string
  icon: string
  parent_type: string | null
}

/** A colour input answers in lower case, so the stored colour is compared and shown in it too. */
export const typeSettings = (typeDef: ActivityTypeDefinition | undefined, name: string): TypeSettings => ({
  color: (typeDef?.color ?? ACTIVITY_FALLBACK_COLOR).toLowerCase(),
  display_category: typeDef?.display_category ?? 'other',
  display_name: typeDef?.display_name ?? toDisplayName(name),
  icon: typeDef?.icon ?? '',
  parent_type: typeDef?.parent_type ?? null,
})

export const changedSettings = (current: TypeSettings, draft: Partial<TypeSettings>): Partial<TypeSettings> =>
  Object.fromEntries(
    Object.entries(draft).filter(([key, value]) => value !== current[key as keyof TypeSettings]),
  )

/** The types that can be the parent of `name`: every one but itself and those below it, which would close a loop. */
export const parentTypeOptions = (
  definitions: Pick<ActivityTypeDefinition, 'display_name' | 'name' | 'parent_type'>[],
  name: string,
): { label: string; value: string }[] => {
  const family = new Set([name])
  // A Set also visits what is added while it is walked.
  for (const parent of family) {
    for (const def of definitions) if (def.parent_type === parent) family.add(def.name)
  }
  return definitions
    .filter((def) => !family.has(def.name))
    .map((def) => ({ label: def.display_name, value: def.name }))
    .sort((a, b) => a.label.localeCompare(b.label))
}
