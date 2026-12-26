import type { PatternFailure, UserRegexRunner } from '../services/user-regex.ts'

import { regexJobs } from '../services/user-regex-jobs.ts'

/** Answers as the real runner does, without its worker and so without its time limit. */
export const inProcessUserRegex: UserRegexRunner = {
  matchRecords: async (_user, patterns, records) => {
    const { invalid, matches } = regexJobs.match({ patterns, records })
    return { failed: new Map(invalid.map((i) => [i, 'invalid'])), matches }
  },
  stripMatches: async (_user, pattern, strings) => {
    const stripped = regexJobs.strip({ pattern, strings })
    return stripped ? { strings: stripped } : { failed: 'invalid', strings: [...strings] }
  },
}

/** The in-process runner, where the patterns in `failing` fail that way. */
export const failingUserRegex = (failing: Record<string, PatternFailure>): UserRegexRunner => ({
  ...inProcessUserRegex,
  matchRecords: async (user, patterns, records) => {
    const { failed, matches } = await inProcessUserRegex.matchRecords(user, patterns, records)
    patterns.forEach(({ source }, i) => {
      if (failing[source]) failed.set(i, failing[source])
    })
    return { failed, matches: matches.map((hits) => hits.filter((i) => !failed.has(i))) }
  },
})
