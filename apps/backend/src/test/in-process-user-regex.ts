import type { UserRegexRunner } from '../services/user-regex.ts'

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
