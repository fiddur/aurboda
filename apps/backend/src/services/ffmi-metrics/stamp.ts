import type { FfmiInputAggregates } from '../../db/index.ts'

/** Bump whenever the rule for the stored values changes, so every user is recalculated once. */
export const FFMI_METRICS_VERSION = 1

export interface FfmiStampInputs {
  aggregates: FfmiInputAggregates
  ignored_sources: readonly string[]
  timezone: string
}

/** A stable string that changes whenever anything the stored fat-free mass index metrics follow from changes. */
export const ffmiStamp = (inputs: FfmiStampInputs): string =>
  JSON.stringify([
    FFMI_METRICS_VERSION,
    inputs.timezone,
    inputs.ignored_sources.toSorted(),
    inputs.aggregates.weight,
    inputs.aggregates.body_fat,
    inputs.aggregates.lean_body_mass,
    inputs.aggregates.height,
  ])
