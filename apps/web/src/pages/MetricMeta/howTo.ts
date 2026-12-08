import type { MetricCatalogEntry, MetricCatalogLink } from '@aurboda/api-spec'

export interface MetricHowTo {
  links: MetricCatalogLink[]
  paragraphs: string[]
}

export const metricHowTo = (entries: MetricCatalogEntry[], metricName: string): MetricHowTo | null => {
  const entry = entries.find((e) => e.name === metricName)
  if (!entry) return null
  const paragraphs = (entry.instructions ?? '')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '')
  const links = entry.links ?? []
  if (paragraphs.length === 0 && links.length === 0) return null
  return { links, paragraphs }
}
