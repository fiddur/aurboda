import type { ScreentimeCategory } from '../db/types.ts'

export interface CompiledRule {
  category: ScreentimeCategory
  regex: RegExp
}

export const compileRules = (categories: ScreentimeCategory[]): CompiledRule[] =>
  categories
    .filter((c) => c.rule_type === 'regex' && c.rule_regex)
    .map((c) => ({
      category: c,
      regex: new RegExp(c.rule_regex!, (c.ignore_case ? 'i' : '') + 'm'),
    }))

/**
 * Returns the deepest matching category's name path, or null if no match. Each rule is tested
 * against the activity, the title and every text in `extra`; on equal depth the first rule wins.
 */
export const resolveCategory = (
  activity: string,
  title: string | undefined | null,
  compiledRules: CompiledRule[],
  extra: readonly string[] = [],
): string[] | null => {
  const fields = [activity, title, ...extra]
  const matches = compiledRules.filter(({ regex }) => fields.some((value) => value && regex.test(value)))

  if (matches.length === 0) return null

  let deepest = matches[0]
  for (let i = 1; i < matches.length; i++) {
    if (matches[i].category.name.length > deepest.category.name.length) {
      deepest = matches[i]
    }
  }

  return deepest.category.name
}
