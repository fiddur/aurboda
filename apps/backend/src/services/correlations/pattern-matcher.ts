import { userRegex, type UserRegexRunner } from '../user-regex.ts'

export type PatternMatcher = (pattern: string, value: string) => boolean

const containsIgnoringCase = (value: string, text: string): boolean =>
  value.toLowerCase().includes(text.toLowerCase())

/**
 * Tests every pattern against every value up front, ignoring case, and answers from that. A pattern
 * that is no valid regular expression is searched for as plain text; one that takes too long matches
 * nothing.
 */
export const buildPatternMatcher = async (
  user: string,
  patterns: readonly string[],
  values: Iterable<string>,
  runner: UserRegexRunner = userRegex,
): Promise<PatternMatcher> => {
  const sources = [...new Set(patterns)]
  const texts = [...new Set(values)]
  const { failed, matches } = await runner.matchRecords(
    user,
    sources.map((source) => ({ flags: 'i', source })),
    texts.map((text) => [text]),
  )

  const known = new Set(texts)
  const matched = new Map(sources.map((source) => [source, new Set<string>()]))
  texts.forEach((text, i) => {
    for (const pattern of matches[i]) matched.get(sources[pattern])?.add(text)
  })
  for (const [index, failure] of failed) {
    if (failure !== 'invalid') continue
    const plain = sources[index]
    matched.set(plain, new Set(texts.filter((text) => containsIgnoringCase(text, plain))))
  }

  return (pattern, value) => {
    const hits = matched.get(pattern)
    if (!hits || !known.has(value)) throw new Error('The pattern matcher was not given this pattern or value')
    return hits.has(value)
  }
}
