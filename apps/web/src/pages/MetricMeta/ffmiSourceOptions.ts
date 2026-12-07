import { ffmiMetrics } from '@aurboda/api-spec'

export interface FfmiSourceOption {
  source: string
  used: boolean
}

export const isFfmiMetric = (metric: string): boolean => (ffmiMetrics as readonly string[]).includes(metric)

/** Every source with body composition values, and every ignored one so it can be turned back on, sorted. */
export const ffmiSourceOptions = (
  observed: readonly string[],
  ignored: readonly string[],
): FfmiSourceOption[] =>
  [...new Set([...observed, ...ignored])]
    .toSorted()
    .map((source) => ({ source, used: !ignored.includes(source) }))

/** The ignored list after turning `source` on (`used`) or off. */
export const withSourceUsed = (ignored: readonly string[], source: string, used: boolean): string[] =>
  used ? ignored.filter((s) => s !== source) : [...new Set([...ignored, source])]
