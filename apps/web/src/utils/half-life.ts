import { halfLifeDaysSchema, measureTrendHalfLifeDays } from '@aurboda/api-spec'

export const EMA_HALF_LIFE_DEFAULT = 15
export const MEASURE_HALF_LIFE_DEFAULT = measureTrendHalfLifeDays

export const parseHalfLife = (raw: string | undefined, fallback: number): number =>
  halfLifeDaysSchema.safeParse(Number(raw)).data ?? fallback
