import type { ChangelogRelease, ChangelogResponse } from '@aurboda/api-spec'

/** A release date written out, read as a local calendar date so no time zone moves it a day. */
export const releaseDateLabel = (date: string, locale?: string): string => {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(year!, month! - 1, day!).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

/** The headline with a full stop, unless it already ends in punctuation. */
export const titleSentence = (title: string): string => (/[.!?…:]$/.test(title) ? title : `${title}.`)

/** The releases of every loaded page in order, each once. */
export const releasesOfPages = (pages: readonly ChangelogResponse[]): ChangelogRelease[] => {
  const seen = new Set<string>()
  return pages
    .flatMap((page) => page.releases)
    .filter((release) => {
      if (seen.has(release.id)) return false
      seen.add(release.id)
      return true
    })
}
