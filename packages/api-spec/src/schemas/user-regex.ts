import { z } from 'zod'

const compiles = (source: string): boolean => {
  try {
    new RegExp(source)
    return true
  } catch {
    return false
  }
}

/**
 * A regular expression a user writes, for request bodies only: a schema that also parses stored or
 * remote data would reject patterns saved before these limits.
 */
export const userRegexSourceSchema = (max: number) =>
  z.string().max(max, { abort: true }).refine(compiles, { message: 'Not a valid regular expression' })

export const MAX_CATEGORY_REGEX_LENGTH = 2000

/** The longest pattern a correlation or chart request may search with. */
export const MAX_MATCH_PATTERN_LENGTH = 500

/** Length only: what is no valid regular expression is searched for as plain text, or by Postgres. */
export const matchPatternSchema = z.string().max(MAX_MATCH_PATTERN_LENGTH)
