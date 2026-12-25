export interface UserPattern {
  source: string
  /** Set by server code, never by the user. */
  flags: string
}

export const MAX_INPUT_LENGTH = 16_384

interface MatchInput {
  patterns: readonly UserPattern[]
  records: readonly (readonly string[])[]
}

interface StripInput {
  pattern: UserPattern
  strings: readonly string[]
}

/** null for a pattern that is invalid: some, such as one too large to compile, only throw when first run. */
const nullWhenInvalid = <T>(run: () => T): T | null => {
  try {
    return run()
  } catch {
    return null
  }
}

const matchingRecords = ({ flags, source }: UserPattern, records: MatchInput['records']): number[] | null =>
  nullWhenInvalid(() => {
    const regex = new RegExp(source, flags)
    return records.flatMap((fields, i) =>
      fields.some((field) => regex.test(field.slice(0, MAX_INPUT_LENGTH))) ? [i] : [],
    )
  })

/** What the worker can be asked to do. These run user-written patterns without any time limit. */
export const regexJobs = {
  match: ({ patterns, records }: MatchInput): { invalid: number[]; matches: number[][] } => {
    const invalid: number[] = []
    const matches: number[][] = records.map(() => [])
    patterns.forEach((pattern, i) => {
      const hits = matchingRecords(pattern, records)
      if (hits === null) invalid.push(i)
      else for (const record of hits) matches[record].push(i)
    })
    return { invalid, matches }
  },
  strip: ({ pattern, strings }: StripInput): string[] | null =>
    nullWhenInvalid(() => {
      const regex = new RegExp(pattern.source, pattern.flags)
      return strings.map(
        (text) => text.slice(0, MAX_INPUT_LENGTH).replaceAll(regex, '') + text.slice(MAX_INPUT_LENGTH),
      )
    }),
}

export type RegexJobs = typeof regexJobs
export type RegexJobKind = keyof RegexJobs
export type RegexJobInput<K extends RegexJobKind> = Parameters<RegexJobs[K]>[0]
export type RegexJobAnswer<K extends RegexJobKind> = ReturnType<RegexJobs[K]>

export interface RegexJobMessage {
  input: RegexJobInput<RegexJobKind>
  kind: RegexJobKind
}
