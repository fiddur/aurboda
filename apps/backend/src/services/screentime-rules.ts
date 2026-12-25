import type { ScreentimeCategory } from '../db/types.ts'

import { auditWarn } from './audit-log.ts'
import { createRecentKeys, type RecentKeys } from './recent-keys.ts'
import { type PatternFailure, userRegex, type UserPattern, type UserRegexRunner } from './user-regex.ts'

export interface ScreentimeRule extends UserPattern {
  category: ScreentimeCategory
}

export const screentimeRules = (categories: ScreentimeCategory[]): ScreentimeRule[] =>
  categories.flatMap((category) =>
    category.rule_type === 'regex' && category.rule_regex
      ? [{ category, flags: category.ignore_case ? 'im' : 'm', source: category.rule_regex }]
      : [],
  )

/** The deepest of the matching rules' name paths, or null without one; on equal depth the first rule wins. */
export const deepestCategory = (rules: ScreentimeRule[], matching: readonly number[]): string[] | null =>
  matching.reduce<string[] | null>((deepest, i) => {
    const { name } = rules[i].category
    return deepest === null || name.length > deepest.length ? name : deepest
  }, null)

/** What a rule is tested against: the activity, the title and every text in `extra`. */
export interface CategorizableRecord {
  activity: string
  extra?: readonly string[]
  title?: string | null
}

export type RuleFailures = ReadonlyMap<ScreentimeRule, PatternFailure>

const SLICE_SIZE = 500

const fieldsOf = ({ activity, extra = [], title }: CategorizableRecord): string[] =>
  [activity, title, ...extra].filter((text): text is string => Boolean(text))

/**
 * The winning category of each record, and the rules that failed, those in `skip` included. A failed
 * rule matches nothing and is left out of the slices after the one it failed in.
 */
export const resolveCategories = async (
  user: string,
  rules: ScreentimeRule[],
  records: readonly CategorizableRecord[],
  runner: UserRegexRunner = userRegex,
  skip: RuleFailures = new Map(),
): Promise<{ categories: (string[] | null)[]; failed: RuleFailures }> => {
  const failed = new Map(skip)
  const categories: (string[] | null)[] = []
  for (let i = 0; i < records.length; i += SLICE_SIZE) {
    const active = rules.filter((rule) => !failed.has(rule))
    const result = await runner.matchRecords(
      user,
      active.map(({ flags, source }) => ({ flags, source })),
      records.slice(i, i + SLICE_SIZE).map(fieldsOf),
    )
    for (const matching of result.matches) categories.push(deepestCategory(active, matching))
    for (const [index, failure] of result.failed) failed.set(active[index], failure)
  }
  return { categories, failed }
}

/**
 * The category to store over `stored`. Once a rule has timed out, no answer or a shallower one may
 * only mean that rule was skipped, so the stored category stays.
 */
export const categoryToStore = (
  stored: string[] | null,
  resolved: string[] | null,
  timedOut: boolean,
): string[] | null => (timedOut && (stored?.length ?? 0) > (resolved?.length ?? 0) ? stored : resolved)

const FAILURE_TEXT: Record<PatternFailure, string> = {
  invalid: 'not a valid regular expression',
  timeout: 'took too long',
}

export interface CategoryResolver {
  resolve: (records: readonly CategorizableRecord[]) => Promise<(string[] | null)[]>
  /** Writes one warning naming every rule that has failed; nothing when none has, or it was written lately. */
  reportFailures: () => Promise<void>
  /** Whether any rule has timed out so far in the run. */
  timedOut: () => boolean
}

export const REPEAT_WARNING_AFTER_MS = 6 * 60 * 60_000

const sharedRecentWarnings = createRecentKeys({ ttlMs: REPEAT_WARNING_AFTER_MS })

/** The user's category rules for one run: a rule that fails is skipped for the rest of the run. */
export const categoryResolver = (
  user: string,
  categories: ScreentimeCategory[],
  {
    recentWarnings = sharedRecentWarnings,
    runner = userRegex,
    warn = auditWarn,
  }: { recentWarnings?: RecentKeys; runner?: UserRegexRunner; warn?: typeof auditWarn } = {},
): CategoryResolver => {
  const rules = screentimeRules(categories)
  let failed: RuleFailures = new Map()

  return {
    reportFailures: async () => {
      if (failed.size === 0) return
      const skipped = rules.flatMap((rule) => {
        const failure = failed.get(rule)
        return failure ? [{ category: rule.category, reason: FAILURE_TEXT[failure] }] : []
      })
      const names = skipped.map(({ category, reason }) => `${category.name.join(' > ')} (${reason})`)
      const message = `Screen time category rules skipped: ${names.join(', ')}`
      const key = JSON.stringify([user, message])
      if (recentWarnings.has(key)) return
      recentWarnings.add(key)
      await warn(user, 'sync', message, { category_ids: skipped.map(({ category }) => category.id) })
    },
    resolve: async (records) => {
      const result = await resolveCategories(user, rules, records, runner, failed)
      failed = result.failed
      return result.categories
    },
    timedOut: () => [...failed.values()].includes('timeout'),
  }
}
