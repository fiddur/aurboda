import type { UpdateAdminSettingsBody } from '@aurboda/api-spec'

type Name = keyof UpdateAdminSettingsBody

/** The status line for an OAuth app, from whether its client id and client secret are stored. */
export const credentialsStatus = ([idSet, secretSet]: boolean[]): string | null => {
  if (idSet && secretSet) return 'Configured'
  return idSet || secretSet ? 'Partially configured' : null
}

/** The update for the fields typed into; a blank field keeps its stored value. */
export const typedCredentials = (
  names: Name[],
  values: Partial<Record<Name, string>>,
): UpdateAdminSettingsBody =>
  Object.fromEntries(names.filter((name) => values[name]).map((name) => [name, values[name]]))

/** The update that removes every field. */
export const clearedCredentials = (names: Name[]): UpdateAdminSettingsBody =>
  Object.fromEntries(names.map((name) => [name, null]))
