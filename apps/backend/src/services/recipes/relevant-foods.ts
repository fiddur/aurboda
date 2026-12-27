import { searchFold } from '@aurboda/api-spec'

const MIN_STEM = 3

const splitWords = (text: string): string[] => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean)

export const lastWord = (text: string): string | undefined => splitWords(text).at(-1)

/** Equal, or one begins with the other: "gula" and "gul", "kycklingfilé" and "kyckling". Both are folded. */
const isSameWord = (a: string, b: string): boolean => {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  return a === b || (shorter.length >= MIN_STEM && longer.startsWith(shorter))
}

/**
 * Those of the foods a typo-tolerant search found that share a word with what an ingredient is called: most words
 * in common first, then those that have its last word, which says what it is, then the order of the search.
 */
export const relevantFoods = <T extends { name: string }>(name: string, foods: T[]): T[] => {
  const words = splitWords(searchFold(name))
  return foods
    .map((food) => {
      const foodWords = splitWords(searchFold(food.name))
      const matched = words.map((word) => foodWords.some((other) => isSameWord(word, other)))
      return { count: matched.filter(Boolean).length, food, hasLast: matched.at(-1) === true }
    })
    .filter(({ count }) => count > 0)
    .toSorted((a, b) => b.count - a.count || Number(b.hasLast) - Number(a.hasLast))
    .map(({ food }) => food)
}
