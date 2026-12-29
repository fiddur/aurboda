import {
  type AddCustomMetricBody,
  CUSTOM_METRIC_NAME_MAX_LENGTH,
  CUSTOM_METRIC_NAME_RE,
  CUSTOM_METRIC_NAME_RULE,
  CUSTOM_METRIC_UNIT_MAX_LENGTH,
  type MetricAggregation,
  type MetricBetter,
  type MetricCatalogEntry,
  type MetricCatalogResult,
  type MetricList,
  type MetricListEntry,
  metricNameFrom,
  searchFold,
  titleCaseMetric,
} from '@aurboda/api-spec'

export interface MetricGroup<T> {
  key: string
  name: string
  items: T[]
}

interface Named {
  name: string
  display_name: string
  aliases?: string[]
  description?: string
}

const textsOf = ({ aliases = [], description, display_name, name }: Named): string[] =>
  [name, name.replaceAll('_', ' '), display_name, ...aliases, ...(description ? [description] : [])].map(
    searchFold,
  )

const matcher = (query: string): ((metric: Named) => boolean) => {
  const q = searchFold(query.trim())
  return (metric) => q === '' || textsOf(metric).some((text) => text.includes(q))
}

const grouped = <T extends { group: string }>(
  groups: readonly { key: string; name: string }[],
  items: readonly T[],
): MetricGroup<T>[] =>
  groups
    .map(({ key, name }) => ({ items: items.filter((item) => item.group === key), key, name }))
    .filter((group) => group.items.length > 0)

export interface MetricSections {
  /** With a measurement, made by the user, or worked out from one with a measurement. */
  yours: MetricGroup<MetricListEntry>[]
  /** The other built-in ones. */
  withoutData: MetricGroup<MetricListEntry>[]
}

export const metricSections = ({ groups, metrics }: MetricList, query: string): MetricSections => {
  const withData = new Set(metrics.filter((metric) => metric.latest).map((metric) => metric.name))
  const isYours = (metric: MetricListEntry): boolean =>
    metric.origin !== 'built_in' ||
    withData.has(metric.name) ||
    (metric.derived_from !== undefined && withData.has(metric.derived_from))
  const matching = metrics.filter(matcher(query))
  return {
    withoutData: grouped(
      groups,
      matching.filter((metric) => !isYours(metric)),
    ),
    yours: grouped(groups, matching.filter(isYours)),
  }
}

/** The catalogue's metrics the user does not have. */
export const catalogMetricGroups = (
  { entries, groups }: MetricCatalogResult,
  query: string,
): MetricGroup<MetricCatalogEntry>[] =>
  grouped(groups, entries.filter((entry) => !entry.in_use).filter(matcher(query)))

/** What adding a catalogue metric stores, the same as its first use does. */
export const catalogMetricBody = ({ display_name, name, unit }: MetricCatalogEntry): AddCustomMetricBody => ({
  description: display_name,
  name,
  unit,
})

/** A metric's own description, unless it only repeats the name. */
export const shownDescription = ({ description, display_name }: MetricListEntry): string | undefined =>
  description && searchFold(description) !== searchFold(display_name) ? description : undefined

export interface MetricForm {
  displayName: string
  /** Null follows the display name. */
  name: string | null
  unit: string
  aggregation: MetricAggregation
  better: MetricBetter
  min: string
  max: string
}

export const EMPTY_METRIC_FORM: MetricForm = {
  aggregation: 'avg',
  better: 'neutral',
  displayName: '',
  max: '',
  min: '',
  name: null,
  unit: '',
}

export const formMetricName = ({ displayName, name }: MetricForm): string =>
  name === null ? metricNameFrom(displayName) : name.trim()

/** The form that defines `metric` again, with the unit its values are stored in. */
export const redefineForm = (metric: string, metrics: readonly MetricListEntry[]): MetricForm => ({
  ...EMPTY_METRIC_FORM,
  displayName: titleCaseMetric(metric),
  name: metric,
  unit: metrics.find((entry) => entry.name === metric)?.unit ?? '',
})

const numberOf = (text: string): number | undefined => (text.trim() === '' ? undefined : Number(text))

export type MetricFormResult = { body: AddCustomMetricBody } | { problem: string | null }

/** What the form adds, or why it cannot yet; a null problem is a form that is only not filled in. */
export const metricFormResult = (form: MetricForm): MetricFormResult => {
  const name = formMetricName(form)
  const displayName = form.displayName.trim()
  const unit = form.unit.trim()
  const min = numberOf(form.min)
  const max = numberOf(form.max)
  if (name === '') return { problem: null }
  if (!CUSTOM_METRIC_NAME_RE.test(name)) return { problem: `Identifier: ${CUSTOM_METRIC_NAME_RULE}` }
  if (name.length > CUSTOM_METRIC_NAME_MAX_LENGTH) {
    return { problem: `Identifier: at most ${CUSTOM_METRIC_NAME_MAX_LENGTH} characters` }
  }
  if (unit === '') return { problem: null }
  if (unit.length > CUSTOM_METRIC_UNIT_MAX_LENGTH) {
    return { problem: `Unit: at most ${CUSTOM_METRIC_UNIT_MAX_LENGTH} characters` }
  }
  if (min !== undefined && max !== undefined && min > max) {
    return { problem: 'The lowest value is above the highest' }
  }
  const saysMore = displayName !== '' && displayName !== name && displayName !== titleCaseMetric(name)
  return {
    body: {
      aggregation: form.aggregation,
      better: form.better,
      ...(saysMore ? { description: displayName } : {}),
      ...(max === undefined ? {} : { max_value: max }),
      ...(min === undefined ? {} : { min_value: min }),
      name,
      separate_metric: true,
      unit,
    },
  }
}

export interface MetricSuggestions {
  /** Metrics that exist already, to open instead of adding a second one. */
  existing: MetricListEntry[]
  catalog: MetricCatalogEntry[]
}

const SUGGESTION_LIMIT = 5

/** What there already is for the metric being added; the one it defines again is not a suggestion. */
export const metricSuggestions = (
  metrics: readonly MetricListEntry[],
  catalogEntries: readonly MetricCatalogEntry[],
  form: MetricForm,
): MetricSuggestions => {
  const query = form.displayName.trim() || formMetricName(form)
  if (query === '') return { catalog: [], existing: [] }
  const q = searchFold(query)
  const matches = matcher(query)
  const isExact = (metric: Named): boolean => textsOf(metric).includes(q)
  const best = <T extends Named>(items: readonly T[]): T[] =>
    [...items.filter(isExact), ...items.filter((item) => !isExact(item))].slice(0, SUGGESTION_LIMIT)

  const aliases = new Map(catalogEntries.map((entry) => [entry.name, entry.aliases]))
  const existing = metrics
    .filter((metric) => metric.origin !== 'no_definition')
    .filter((metric) => matches({ ...metric, aliases: aliases.get(metric.name) }))
  return {
    catalog: best(catalogEntries.filter((entry) => !entry.in_use && matches(entry))),
    existing: best(existing),
  }
}
