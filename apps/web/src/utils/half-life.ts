import { halfLifeDaysSchema, measureTrendHalfLifeDays } from '@aurboda/api-spec'

export const EMA_HALF_LIFE_DEFAULT = 15
export const MEASURE_HALF_LIFE_DEFAULT = measureTrendHalfLifeDays

/** A half-life from a URL, or `fallback` when a trend cannot have it. */
export const parseHalfLife = (raw: string | undefined, fallback: number): number =>
  halfLifeDaysSchema.safeParse(Number(raw)).data ?? fallback
