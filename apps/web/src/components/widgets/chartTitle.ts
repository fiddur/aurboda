import { type ActivityMeasure, measureFilterSubject, measureGoalTitle } from '@aurboda/api-spec'

import { tagList } from '../../pages/Journal/journal-list'
import { toDisplayName } from '../../utils/displayName'

interface ChartSource {
  filter_field?: string
  filter_value?: string
  measure?: ActivityMeasure
  pattern?: string
  source_type: string
}

/** `Bench Press · Best e1RM` or `Chest · Sets` for an activity-measure chart; undefined for any other source. */
export const measureChartTitle = ({
  filter_field,
  filter_value,
  measure,
  pattern,
  source_type,
}: ChartSource): string | undefined => {
  if (source_type !== 'activity_type' || (measure === undefined && filter_value === undefined)) {
    return undefined
  }
  const typeName = pattern ? toDisplayName(pattern) : undefined
  const subject = measureFilterSubject(filter_field, filter_value)
  return measure ? measureGoalTitle(measure, subject, typeName) : (subject ?? typeName)
}

interface JournalTitleSource {
  aggregation?: string
  journal_tags?: string
  source_type: string
}

/** `Journal entries` or `Journal words`, then ` · #travel #work` when filtered by tags; undefined for any other source. */
export const journalChartTitle = ({
  aggregation,
  journal_tags,
  source_type,
}: JournalTitleSource): string | undefined => {
  if (source_type !== 'journal') return undefined
  const base = aggregation === 'sum' ? 'Journal words' : 'Journal entries'
  const tags = tagList(journal_tags)
  return tags.length > 0 ? `${base} · ${tags.map((tag) => `#${tag}`).join(' ')}` : base
}
