import type { RecipeNumbers } from '@aurboda/api-spec'

import { NUTRIENT_FIELDS } from '@aurboda/api-spec'

const energyOf = ({
  minimum_fields,
  per_100_g,
  per_portion,
}: RecipeNumbers): { amount: string; base: string } | undefined => {
  const kcal = (per_portion ?? per_100_g)?.calories
  if (kcal === undefined) return undefined
  const atLeast = minimum_fields.includes('calories') ? 'at least ' : ''
  return { amount: `${atLeast}${kcal.toFixed(0)} kcal`, base: per_portion ? 'per portion' : 'per 100 g' }
}

const asSentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`

/** The energy as stored and as on the page now; undefined when neither has any. */
export const energyChangeText = (saved: RecipeNumbers, page: RecipeNumbers): string | undefined => {
  const before = energyOf(saved)
  const after = energyOf(page)
  if (!before && !after) return undefined
  const was = before ? `${before.amount} ${before.base} before` : 'energy unknown before'
  if (!after) return asSentence(`${was}, unknown now`)
  return asSentence(`${was}, ${after.amount}${after.base === before?.base ? '' : ` ${after.base}`} now`)
}

const amountText = (value: number): string => String(Math.round(value * 10) / 10)

/** "6 now, 4 before"; undefined when both read the same or either is unknown. */
const nowAndBefore = (before: number | undefined, now: number | undefined, unit = ''): string | undefined => {
  if (before === undefined || now === undefined) return undefined
  const [was, is] = [amountText(before), amountText(now)]
  return was === is ? undefined : `${is}${unit} now, ${was}${unit} before`
}

/** A new number of portions, which tells why the numbers changed, or what did when no nutrient has. */
export const sizeChangeText = (
  saved: RecipeNumbers,
  page: RecipeNumbers,
  changedFields: string[],
): string | undefined => {
  const portions = nowAndBefore(saved.servings, page.servings)
  if (portions) return `Number of portions: ${portions}.`
  if (changedFields.length > 0) return undefined
  const portionWeight = nowAndBefore(saved.portion_weight_g, page.portion_weight_g, ' g')
  if (portionWeight) return `Weight of a portion: ${portionWeight}.`
  const totalWeight = nowAndBefore(saved.total_weight_g, page.total_weight_g, ' g')
  if (totalWeight) return `Weight of the recipe: ${totalWeight}.`
  return 'Only a weight, or which values are minimums, changed.'
}

const inSentence = (label: string): string =>
  label.replaceAll(/\b[A-Z](?=[a-z])/g, (letter) => letter.toLowerCase())

/** Which nutrients beside the energy changed, by name when they are few; undefined when there are none. */
export const changedNutrientsText = (changedFields: string[]): string | undefined => {
  const labels = NUTRIENT_FIELDS.filter(
    ({ name }) => name !== 'calories' && changedFields.includes(name),
  ).map(({ label }) => inSentence(label))
  if (labels.length === 0) return undefined
  if (labels.length === 1) return asSentence(`${labels[0]} changed`)
  const [named, last] =
    labels.length > 3
      ? [labels.slice(0, 2), `${labels.length - 2} more`]
      : [labels.slice(0, -1), labels[labels.length - 1]]
  return asSentence(`${named.join(', ')} and ${last} changed`)
}
