import {
  CHANGELOG_RELEASE_ID_RE,
  CHANGELOG_TEXT_MAX,
  CHANGELOG_TITLE_MAX,
  type ChangelogItem,
  type ChangelogRelease,
} from '@aurboda/api-spec'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import type { RaiseNotificationInput } from './notifications.ts'

export const DOCS_BLOB_BASE = 'https://github.com/fiddur/aurboda/blob/main/'

/** The repository root's `CHANGELOG.md`; `/app/CHANGELOG.md` in the image. */
export const CHANGELOG_PATH = fileURLToPath(new URL('../../../../CHANGELOG.md', import.meta.url))

interface Bullet {
  line: number
  source: string
}

interface Section {
  heading: string
  line: number
  bullets: Bullet[]
  strays: number[]
}

const HEADLINE_RE = /^\*\*(.+?)\*\*\.?\s*(.*)$/
const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g
const TRAILING_LINK_RE = /\s*\[[^\]]*\]\(([^)\s]+)\)\s*$/
const LEFTOVER_MARKDOWN_RE = /\*\*|\[|`/

const tokenize = (markdown: string): Section[] => {
  const sections: Section[] = []
  let bullet: Bullet | undefined
  markdown.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1
    const section = sections.at(-1)
    if (raw.startsWith('## ')) {
      sections.push({ bullets: [], heading: raw.slice(3).trim(), line, strays: [] })
      bullet = undefined
    } else if (section == null) {
      return
    } else if (raw.startsWith('- ')) {
      bullet = { line, source: raw.slice(2).trim() }
      section.bullets.push(bullet)
    } else if (raw.trim() === '') {
      bullet = undefined
    } else if (bullet != null && raw.startsWith('  ')) {
      bullet.source = `${bullet.source} ${raw.trim()}`
    } else {
      section.strays.push(line)
    }
  })
  return sections
}

interface SplitBullet {
  title: string
  rest: string
  text: string | null
  target: string | null
}

const splitBullet = (source: string): SplitBullet | null => {
  const match = HEADLINE_RE.exec(source)
  if (match == null) return null
  const title = match[1]!.trim().replace(/\.$/, '')
  const rest = match[2]!.trim()
  const link = TRAILING_LINK_RE.exec(rest)
  const text = (link == null ? rest : rest.slice(0, link.index)).trim()
  return { rest, target: link?.[1] ?? null, text: text === '' ? null : text, title }
}

const docsPath = (target: string): string => target.split('#')[0]!

const resolveLink = (target: string | null): string | null => {
  if (target == null) return null
  if (target.startsWith('docs/')) return `${DOCS_BLOB_BASE}${target}`
  if (target.startsWith('https://')) return target
  return null
}

/** The releases of a changelog, newest first. Lenient: whatever it cannot read is left out. */
export const parseChangelog = (markdown: string): ChangelogRelease[] =>
  tokenize(markdown)
    .filter((section) => CHANGELOG_RELEASE_ID_RE.test(section.heading))
    .map((section) => ({
      date: section.heading.slice(0, 10),
      id: section.heading,
      items: section.bullets.flatMap((bullet): ChangelogItem[] => {
        const split = splitBullet(bullet.source)
        return split == null || split.title === ''
          ? []
          : [{ link: resolveLink(split.target), text: split.text, title: split.title }]
      }),
    }))
    .filter((release) => release.items.length > 0)
    .toSorted((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))

const bulletProblems = (bullet: Bullet, docExists: (repoPath: string) => boolean): string[] => {
  const at = `line ${bullet.line}`
  const split = splitBullet(bullet.source)
  if (split == null || split.title === '') return [`${at}: a bullet must start with a bold headline (**…**)`]
  const problems: string[] = []
  if (split.title.length > CHANGELOG_TITLE_MAX) {
    problems.push(`${at}: the title is ${split.title.length} characters, over ${CHANGELOG_TITLE_MAX}`)
  }
  if (split.text != null && split.text.length > CHANGELOG_TEXT_MAX) {
    problems.push(`${at}: the text is ${split.text.length} characters, over ${CHANGELOG_TEXT_MAX}`)
  }
  const links = [...split.rest.matchAll(LINK_RE)]
  if (links.length > 1) {
    problems.push(`${at}: at most one link per bullet`)
    return problems
  }
  if (links.length === 1 && split.target == null) {
    problems.push(`${at}: the link must come last`)
    return problems
  }
  if (split.text != null && LEFTOVER_MARKDOWN_RE.test(split.text)) {
    problems.push(`${at}: the text must be plain, without markdown (**, [ or \`)`)
  }
  if (split.target != null) {
    if (split.target.startsWith('docs/')) {
      if (!docExists(docsPath(split.target))) {
        problems.push(`${at}: the link target ${docsPath(split.target)} does not exist`)
      }
    } else if (!split.target.startsWith('https://')) {
      problems.push(`${at}: the link target ${split.target} is neither docs/… nor https://…`)
    }
  }
  return problems
}

/** Everything that breaks the changelog's format, each naming its line; empty when the file is fine. */
export const validateChangelog = (
  markdown: string,
  deps: { docExists: (repoPath: string) => boolean },
): string[] => {
  let previous: string | undefined
  return tokenize(markdown).flatMap((section) => {
    const problems: string[] = []
    const at = `line ${section.line}`
    if (!CHANGELOG_RELEASE_ID_RE.test(section.heading)) {
      problems.push(
        `${at}: heading "## ${section.heading}" is not a release id (YYYY-MM-DD, or YYYY-MM-DD.2 to .9)`,
      )
    } else {
      if (previous != null && section.heading >= previous) {
        problems.push(`${at}: ${section.heading} comes after ${previous}; ids must be strictly descending`)
      }
      previous = section.heading
    }
    if (section.bullets.length === 0) problems.push(`${at}: section ${section.heading} has no items`)
    for (const line of section.strays) {
      problems.push(`line ${line}: not a bullet (- **…**) or its two-space continuation`)
    }
    for (const bullet of section.bullets) problems.push(...bulletProblems(bullet, deps.docExists))
    return problems
  })
}

export interface ReadChangelogDeps {
  readFile?: (path: string) => string
  warn?: (message: string) => void
}

/** The parsed changelog file; a missing or unreadable file warns once and gives no releases. */
export const readChangelogFile = (
  path: string = CHANGELOG_PATH,
  {
    readFile = (file) => readFileSync(file, 'utf8'),
    warn = (message) => console.warn(message),
  }: ReadChangelogDeps = {},
): ChangelogRelease[] => {
  try {
    return parseChangelog(readFile(path))
  } catch (error) {
    warn(`⚠️ No changelog read from ${path}: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
}

export const changelogPage = (
  releases: readonly ChangelogRelease[],
  { limit, before }: { limit: number; before?: string },
): { releases: ChangelogRelease[]; next_before: string | null } => {
  const older = before == null ? releases : releases.filter((release) => release.id < before)
  const page = older.slice(0, limit)
  return { next_before: older.length > limit ? (page.at(-1)?.id ?? null) : null, releases: page }
}

const BODY_TITLES = 3

export const releaseNotification = (release: ChangelogRelease): RaiseNotificationInput => {
  const titles = release.items.map((item) => item.title)
  const shown = titles.slice(0, BODY_TITLES).join(' · ')
  const more = titles.length - BODY_TITLES
  return {
    body: more > 0 ? `${shown} and ${more} more` : shown,
    data: { release_id: release.id },
    dedupe_key: `release:${release.id}`,
    link: '/changelog',
    title: "What's new in Aurboda",
    type: 'release',
  }
}

export interface AnnounceChangelogDeps {
  releases: readonly ChangelogRelease[]
  getAnnounced: () => Promise<string | null>
  setAnnounced: (id: string) => Promise<void>
  listUsers: () => Promise<string[]>
  raiseBestEffort: (user: string, input: RaiseNotificationInput) => Promise<void>
  log?: (message: string, error: unknown) => void
}

/**
 * Notifies every user of the newest release once. Raised before it is stored, so a crash in between
 * repeats it, which the notification's dedupe key makes harmless (overlapping deploys start two instances).
 */
export const announceChangelog = async ({
  releases,
  getAnnounced,
  setAnnounced,
  listUsers,
  raiseBestEffort,
  log = (message, error) => console.error(message, error),
}: AnnounceChangelogDeps): Promise<'announced' | 'none' | 'unchanged'> => {
  const newest = releases[0]
  if (newest == null) return 'none'
  try {
    const announced = await getAnnounced()
    if (announced != null && announced !== '' && newest.id <= announced) return 'unchanged'
    const notification = releaseNotification(newest)
    for (const user of await listUsers()) await raiseBestEffort(user, notification)
    await setAnnounced(newest.id)
    return 'announced'
  } catch (error) {
    log('⚠️ Failed to announce the changelog:', error)
    return 'unchanged'
  }
}
