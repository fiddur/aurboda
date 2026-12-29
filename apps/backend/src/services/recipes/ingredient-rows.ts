import { ingredientMeasure, isIngredientUnit, searchFold } from '@aurboda/api-spec'

import { positiveNumber } from './text.ts'

interface Amount {
  amount?: number
  unit?: string
}

/** The amount is that of the package's content when the line says how large the package is. */
export interface IngredientRow extends Amount {
  /** The whole line as the page has it. */
  text: string
  /** What the ingredient is called, without its amount. */
  name?: string
}

const FRACTIONS: Readonly<Record<string, number>> = {
  '¼': 1 / 4,
  '½': 1 / 2,
  '¾': 3 / 4,
  '⅛': 1 / 8,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
}
const FRACTION = `[${Object.keys(FRACTIONS).join('')}]`
const NUMBER = [
  String.raw`\d+\s+\d+\/\d+`,
  String.raw`\d+\/\d+`,
  String.raw`\d+\s*${FRACTION}`,
  FRACTION,
  String.raw`\d{1,3}(?:\s000)+`,
  String.raw`\d+(?:[.,]\d+)?`,
].join('|')
const RANGE_SIGN = String.raw`\s*[-–—]\s*|\s+(?:till|to)\s+`

const APPROXIMATELY = /^(?:ca|cirka|about)\b\.?\s*/i
/** Not "3 % fat", and no number that goes on in a way that is not understood. */
const LEADING_NUMBER = new RegExp(`^(${NUMBER})(?:(?:${RANGE_SIGN})(${NUMBER}))?(?!\\d|[.,/]\\d|\\s*%)`, 'iu')
const LEADING_WORD =
  /^(?:(?:(?:en|ett|a|an|one)\s+)?(?<half>halv|halvt|half)(?:\s+(?:a|an))?|(?:en|ett|a|an|one))\s+(?=\S)/i
const LEADING_UNIT = /^\s*(\p{L}+)(?!\p{L})\.?/u
/** As in "400 g" and "14-ounce". */
const SIZE_UNIT = /^[\s-]*(\p{L}+)(?!\p{L})\.?/u
const PARENTHESES = /\(([^()]*)(?:\)|$)/g
const EACH = /(?<!\p{L})[àá]\s*/giu
const EACH_IN_PARENTHESES = /(?<!\p{L})[aàá]\s*/giu
const RANGE_WITH_A = new RegExp(
  `^((?:(?:ca|cirka|about)\\b\\.?\\s*)?)(${NUMBER})\\s*[àá]\\s*(${NUMBER})`,
  'iu',
)
/** As in "250g/9oz flour". */
const SECOND_MEASURE = new RegExp(`^\\s*/\\s*(?:${NUMBER})\\s*(\\p{L}+)(?!\\p{L})\\.?`, 'iu')
/** What holds more than one piece, so that "2 paket lax (2 à 125 g)" can be two or four of them. */
const PACKAGE =
  /(?:paket|pack|pkt|frp|fp|förp(?:ackning(?:ar)?)?|burk(?:ar)?|pås(?:e|ar)|ask(?:ar)?|tråg|låd(?:a|or)|kartong(?:er)?|(?<!\p{L})(?:cans?|tins?|jars?|pack(?:s|et|ets|ages?)|bag(?:s)?|box(?:es)?|cartons?|trays?))(?!\p{L})/iu
const PURPOSE =
  /\s+(?:till|för|for|to|as)\s+(?:servering|serveringen|garnering|dekoration|stekning|fritering|formen|pensling|serve|serving|garnish|fry|frying|taste)(?!\p{L}).*$/iu

/** "1,000 g" is a thousand; of anything larger a recipe has no thousand, so "1,250 kg" is a decimal. */
const hasThousandsComma = (text: string, after: string): boolean =>
  /^[1-9]\d{0,2},\d{3}$/.test(text) && /^\s*(?:g|grams?|mg|ml)(?!\p{L})/iu.test(after)

/** `after` is what follows the number in the line. */
const numberValue = (text: string, after: string): number => {
  if (hasThousandsComma(text, after)) return Number(text.replace(',', ''))
  const sum = text
    .replaceAll(/\s(?=000)/g, '')
    .replace(',', '.')
    .replace(new RegExp(FRACTION, 'u'), (sign) => ` ${FRACTIONS[sign]}`)
    .trim()
    .split(/\s+/)
    .map((part) => {
      const [over, under = '1'] = part.split('/')
      return Number(over) / Number(under)
    })
  return sum.reduce((total, part) => total + part, 0)
}

/** The middle of a range. "1-1/2" is one and a half, not a range. */
const rangeValue = (from: number, to: number | undefined): number => {
  if (to === undefined) return from
  return to < 1 && Number.isInteger(from) && from > 0 ? from + to : (from + to) / 2
}

const leadingAmount = (text: string): { amount?: number; rest: string } => {
  const line = text.replace(APPROXIMATELY, '')
  const number = LEADING_NUMBER.exec(line)
  if (number) {
    const rest = line.slice(number[0].length)
    // "7up" is a name; "200g" is an amount.
    const [, stuck] = /^(\p{L}+)/u.exec(rest) ?? []
    if (stuck !== undefined && !isIngredientUnit(stuck)) return { rest: text }
    const to = number[2] === undefined ? undefined : numberValue(number[2], rest)
    return { amount: rangeValue(numberValue(number[1], rest), to), rest }
  }
  const word = LEADING_WORD.exec(line)
  if (word) return { amount: word.groups?.half ? 0.5 : 1, rest: line.slice(word[0].length) }
  return { rest: text }
}

interface Size {
  amount: number
  unit: string
}

const isWeightOrVolume = (unit: string | undefined): boolean =>
  ['g', 'ml'].includes(ingredientMeasure(unit).measure)

/** The weight or volume `text` starts with, and how much of the text says it. */
const sizeAtStart = (text: string): { length: number; size: Size } | undefined => {
  const line = text.replace(APPROXIMATELY, '')
  const number = LEADING_NUMBER.exec(line)
  if (!number) return undefined
  const after = line.slice(number[0].length)
  const [matched, unit] = SIZE_UNIT.exec(after) ?? []
  if (matched === undefined || !isWeightOrVolume(unit)) return undefined
  const to = number[2] === undefined ? undefined : numberValue(number[2], after)
  const amount = positiveNumber(rangeValue(numberValue(number[1], after), to))
  if (amount === undefined) return undefined
  return { length: text.length - line.length + number[0].length + matched.length, size: { amount, unit } }
}

/** The first size that `each` stands before, and the text without the two. */
const sizeOfEach = (text: string, each: RegExp): { rest: string; size: Size } | undefined => {
  for (const { 0: sign, index } of text.matchAll(each)) {
    const start = index + sign.length
    const found = sizeAtStart(text.slice(start))
    if (found) {
      const after = text.slice(start + found.length).replace(/^\s*\/\s*\p{L}+/u, '')
      return { rest: `${text.slice(0, index)} ${after}`, size: found.size }
    }
  }
  return undefined
}

const plainLine = (text: string): string =>
  text.normalize('NFC').replaceAll('⁄', '/').replaceAll(/\s+/g, ' ').trim()

/**
 * "8 à 30 g" is eight of 30 g, while "2 à 3 dl", "10 à 15 g" and "50 à 150 g" are ranges. In "12 köttbullar (12 à 20 g)"
 * the count is the line's own.
 */
const isSizeOfPieces = (count: number, size: number, after: string, lineCount?: number): boolean =>
  isWeightOrVolume(SIZE_UNIT.exec(after)?.[1]) &&
  size >= 10 &&
  (count === lineCount || (count < 20 && size > 2 * count))

/** Between two rising numbers "à" is "to", unless the second is the size of each. */
const withPlainRange = (line: string, lineCount?: number): string =>
  line.replace(RANGE_WITH_A, (whole, before: string, first: string, second: string) => {
    const after = line.slice(whole.length)
    const [from, to] = [numberValue(first, ''), numberValue(second, after)]
    return from < to && !isSizeOfPieces(from, to, after, lineCount) ? `${before}${first}-${second}` : whole
  })

interface PackageSize {
  each?: Size
  /** Of all of it, and of how many pieces when that is said. */
  whole?: Size & { pieces?: number }
}

/** "(à 400 g)" is the size of each, and "(4 à 125 g)" and "(500 g, 4 à 125 g)" are the size of the whole. */
const sizeInParentheses = (inside: string): PackageSize => {
  const start = sizeAtStart(inside)
  const each = sizeOfEach(inside, EACH_IN_PARENTHESES)
  if (!each) return { whole: start?.size }
  if (start) {
    const others = each.rest.slice(start.length)
    if (!/\d/.test(others)) return { each: each.size, whole: start.size }
    return { whole: { ...start.size, pieces: leadingAmount(others.replace(/^[\s,;:]+/, '')).amount } }
  }
  const pieces = leadingAmount(each.rest.trim()).amount
  if (pieces === undefined) return { each: each.size }
  const amount = positiveNumber(pieces * each.size.amount)
  return { whole: amount === undefined ? undefined : { amount, pieces, unit: each.size.unit } }
}

/**
 * The line without its parentheses and without the size of a package, and that size. A whole that is said after the
 * size of each is something else, as in "1 burk (à 400 g) kikärter (240 g avrunnen)".
 */
const takePackageSize = (text: string, lineCount?: number): PackageSize & { rest: string } => {
  const line = withPlainRange(plainLine(text))
  const inParentheses = [...line.matchAll(PARENTHESES)].map(([, inside]) =>
    sizeInParentheses(withPlainRange(inside.trim(), lineCount)),
  )
  const outside = line.replaceAll(PARENTHESES, ' ')
  const each = sizeOfEach(outside, EACH)
  if (each) return { each: each.size, rest: plainLine(each.rest) }
  const firstEach = inParentheses.findIndex((size) => size.each)
  const upToEach = firstEach === -1 ? inParentheses : inParentheses.slice(0, firstEach + 1)
  return {
    each: inParentheses[firstEach]?.each,
    rest: plainLine(outside),
    whole: upToEach.map((size) => size.whole).find(Boolean),
  }
}

/**
 * "2 filéer à 150 g" is 300 g and "1 burk (400 ml)" is 400 ml. "2 burkar (400 g)" stays two, since that can be the
 * size of each or of both, but "4 laxfiléer (4 à 125 g)" says its own number again and is 500 g. An amount that is a
 * weight or a volume already is kept.
 */
export const withPackageSize = ({ amount, unit }: Amount, text: string): Amount => {
  if (isWeightOrVolume(unit)) return { amount, unit }
  const { each, rest, whole } = takePackageSize(text, amount)
  const isSizeOfAll = whole?.pieces === amount && !PACKAGE.test(`${unit ?? ''} ${rest}`)
  if (whole && ((amount ?? 1) === 1 || isSizeOfAll)) return { amount: whole.amount, unit: whole.unit }
  const total = each && positiveNumber((amount ?? 1) * each.amount)
  return total === undefined ? { amount, unit } : { amount: total, unit: each?.unit }
}

const nameIn = (text: string): string | undefined => {
  const [name] = text
    .replace(/^\s*of\s+/i, '')
    .replaceAll(/\s*,?\s*efter smak(?!\p{L})/giu, '')
    .replace(PURPOSE, '')
    .split(/,(?!\d)/)
  return name.trim() || undefined
}

const withoutSecondMeasure = (text: string): string =>
  text.replace(SECOND_MEASURE, (whole, unit: string) => (isIngredientUnit(unit) ? '' : whole))

/** An ingredient line in Swedish or English: its amount first, then a unit, then the name up to the first comma. */
export const parseIngredientLine = (text: string): IngredientRow => {
  const leading = leadingAmount(takePackageSize(text).rest)
  if (leading.amount === undefined) return { ...withPackageSize({}, text), name: nameIn(leading.rest), text }
  const [matched = '', unit = ''] = LEADING_UNIT.exec(leading.rest) ?? []
  const hasUnit = isIngredientUnit(unit)
  const amount = positiveNumber(leading.amount)
  return {
    ...withPackageSize({ amount, unit: hasUnit && amount !== undefined ? unit : undefined }, text),
    name: nameIn(hasUnit ? withoutSecondMeasure(leading.rest.slice(matched.length)) : leading.rest),
    text,
  }
}

const MAX_NAME_KEY = 200

/** What an ingredient's name is remembered by; empty when there is nothing to remember. */
export const ingredientNameKey = (name: string | undefined): string =>
  searchFold(name ?? '')
    .trim()
    .slice(0, MAX_NAME_KEY)
    .toWellFormed()

const WATER = new Set(['vatten', 'water', 'is', 'ice'])
const HOW_WARM = new Set([
  'kallt',
  'ljummet',
  'varmt',
  'hett',
  'kokande',
  'iskallt',
  'cold',
  'lukewarm',
  'warm',
  'hot',
  'boiling',
])

/** Water has nothing to count, so leaving it out takes nothing from the numbers. */
export const addsNothing = ({ name }: Pick<IngredientRow, 'name'>): boolean => {
  const words = searchFold(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
  return words.some((word) => WATER.has(word)) && words.every((word) => WATER.has(word) || HOW_WARM.has(word))
}
