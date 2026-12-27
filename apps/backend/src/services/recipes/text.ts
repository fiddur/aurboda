export const MAX_TITLE = 255
export const MAX_UNIT = 100
export const MAX_INGREDIENT = 500
export const MAX_INGREDIENTS = 300

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Text from a page: trimmed and capped, without control characters (Postgres refuses a NUL). */
export const pageText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined
  const text = value
    .replaceAll(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, max)
    .toWellFormed()
    .trim()
  return text === '' ? undefined : text
}

export const positiveNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

export const httpsUrl = (value: unknown, base?: string): string | undefined => {
  if (typeof value !== 'string' || !URL.canParse(value, base)) return undefined
  const url = new URL(value, base)
  return url.protocol === 'https:' && url.href.length <= 2000 ? url.href : undefined
}

export const isoTime = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString()
}

/** The lines that hold text, at most `MAX_INGREDIENTS` of them. */
export const ingredientLines = (values: unknown[]): string[] =>
  values
    .slice(0, MAX_INGREDIENTS)
    .map((value) => pageText(value, MAX_INGREDIENT))
    .filter((line) => line !== undefined)
