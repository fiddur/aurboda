import type { ChangelogRelease } from '@aurboda/api-spec'

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

import {
  announceChangelog,
  CHANGELOG_PATH,
  changelogPage,
  DOCS_BLOB_BASE,
  parseChangelog,
  readChangelogFile,
  releaseNotification,
  validateChangelog,
} from './changelog.ts'

const SAMPLE = `# What's new in Aurboda

Preamble with **bold** and a [link](https://example.com).

## 2026-12-03.2

- **Second release.** Same day. [Read more](docs/features/goals.md#streaks)

## 2026-12-03

- **Garmin syncs again.** The key is renewed in time. [Read more](docs/garmin.md)
- **A headline only**
- **Wrapped one.** This sentence wraps
  onto the next line. [Docs](https://example.com/page)

## 2026-11-20

- **Older.**
`

const docExists = (path: string) => ['docs/garmin.md', 'docs/features/goals.md'].includes(path)

describe('parseChangelog', () => {
  test('reads sections newest first, ignoring the preamble', () => {
    const releases = parseChangelog(SAMPLE)
    expect(releases.map((release) => release.id)).toEqual(['2026-12-03.2', '2026-12-03', '2026-11-20'])
    expect(releases[0]?.date).toBe('2026-12-03')
  })

  test('splits each bullet into title, text and absolute link', () => {
    const [, december] = parseChangelog(SAMPLE)
    expect(december?.items).toEqual([
      {
        link: `${DOCS_BLOB_BASE}docs/garmin.md`,
        text: 'The key is renewed in time.',
        title: 'Garmin syncs again',
      },
      { link: null, text: null, title: 'A headline only' },
      {
        link: 'https://example.com/page',
        text: 'This sentence wraps onto the next line.',
        title: 'Wrapped one',
      },
    ])
  })

  test('keeps the fragment of a docs link', () => {
    expect(parseChangelog(SAMPLE)[0]?.items[0]?.link).toBe(
      'https://github.com/fiddur/aurboda/blob/main/docs/features/goals.md#streaks',
    )
  })

  test('skips what it cannot read and never throws', () => {
    const markdown = `## not-a-date

- **Hidden.**

## 2026-12-01

- no headline here
- **Kept.** [x](ftp://example.com)
`
    expect(parseChangelog(markdown)).toEqual([
      { date: '2026-12-01', id: '2026-12-01', items: [{ link: null, text: null, title: 'Kept' }] },
    ])
    expect(parseChangelog('')).toEqual([])
  })

  test('sorts sections newest first whatever the file order', () => {
    const markdown = '## 2026-11-01\n\n- **A.**\n\n## 2026-12-01\n\n- **B.**\n'
    expect(parseChangelog(markdown).map((release) => release.id)).toEqual(['2026-12-01', '2026-11-01'])
  })
})

describe('validateChangelog', () => {
  test('finds nothing wrong with a well-formed file', () => {
    expect(validateChangelog(SAMPLE, { docExists })).toEqual([])
  })

  test('checks a docs link without its fragment', () => {
    const checked: string[] = []
    validateChangelog('## 2026-12-01\n\n- **A.** [x](docs/features/goals.md#streaks)\n', {
      docExists: (path) => {
        checked.push(path)
        return true
      },
    })
    expect(checked).toEqual(['docs/features/goals.md'])
  })

  test('reports a heading that is not a release id', () => {
    const problems = validateChangelog('## Unreleased\n\n- **A.**\n', { docExists })
    expect(problems).toEqual([expect.stringMatching(/line 1.*Unreleased/)])
  })

  test('reports ids that are not strictly descending', () => {
    const problems = validateChangelog('## 2026-11-01\n\n- **A.**\n\n## 2026-11-01\n\n- **B.**\n', {
      docExists,
    })
    expect(problems).toEqual([expect.stringMatching(/line 5.*2026-11-01.*descending/)])
  })

  test('reports a section with no items', () => {
    expect(validateChangelog('## 2026-12-01\n\n## 2026-11-01\n\n- **A.**\n', { docExists })).toEqual([
      expect.stringMatching(/2026-12-01.*no items/),
    ])
  })

  test('reports a bullet without a bold headline', () => {
    expect(validateChangelog('## 2026-12-01\n\n- Plain text.\n', { docExists })).toEqual([
      expect.stringMatching(/line 3.*bold headline/),
    ])
  })

  test('reports a title or text over the limits', () => {
    const title = 'T'.repeat(81)
    const text = 'x'.repeat(201)
    expect(validateChangelog(`## 2026-12-01\n\n- **${title}.** ${text}\n`, { docExists })).toEqual([
      expect.stringMatching(/line 3.*title.*80/),
      expect.stringMatching(/line 3.*text.*200/),
    ])
  })

  test('reports more than one link, and a link that is not last', () => {
    expect(
      validateChangelog('## 2026-12-01\n\n- **A.** [a](https://a.example) [b](https://b.example)\n', {
        docExists,
      }),
    ).toEqual([expect.stringMatching(/line 3.*one link/)])
    expect(
      validateChangelog('## 2026-12-01\n\n- **A.** See [a](https://a.example) here.\n', { docExists }),
    ).toEqual([expect.stringMatching(/line 3.*last/)])
  })

  test('reports leftover markdown in the text', () => {
    expect(validateChangelog('## 2026-12-01\n\n- **A.** Uses `code` here.\n', { docExists })).toEqual([
      expect.stringMatching(/line 3.*markdown/),
    ])
    expect(validateChangelog('## 2026-12-01\n\n- **A.** Some **bold**.\n', { docExists })).toEqual([
      expect.stringMatching(/line 3.*markdown/),
    ])
  })

  test('reports a docs target that does not exist and a target of another kind', () => {
    expect(
      validateChangelog('## 2026-12-01\n\n- **A.** [x](docs/missing.md)\n- **B.** [y](http://a.example)\n', {
        docExists,
      }),
    ).toEqual([
      expect.stringMatching(/line 3.*docs\/missing\.md.*does not exist/),
      expect.stringMatching(/line 4.*http:\/\/a\.example/),
    ])
  })

  test('reports a stray line inside a section', () => {
    expect(validateChangelog('## 2026-12-01\n\nA paragraph.\n\n- **A.**\n', { docExists })).toEqual([
      expect.stringMatching(/line 3.*not a bullet/),
    ])
  })

  test("the repository's CHANGELOG.md is valid", () => {
    const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
    const markdown = readFileSync(CHANGELOG_PATH, 'utf8')
    expect(validateChangelog(markdown, { docExists: (path) => existsSync(`${repoRoot}${path}`) })).toEqual([])
    expect(parseChangelog(markdown).length).toBeGreaterThan(0)
  })
})

describe('readChangelogFile', () => {
  test('reads and parses the file', () => {
    expect(readChangelogFile('/x/CHANGELOG.md', { readFile: () => SAMPLE }).length).toBe(3)
  })

  test('warns once and gives no releases when the file is missing', () => {
    const warnings: string[] = []
    const releases = readChangelogFile('/x/CHANGELOG.md', {
      readFile: () => {
        throw Object.assign(new Error('nope'), { code: 'ENOENT' })
      },
      warn: (message) => warnings.push(message),
    })
    expect(releases).toEqual([])
    expect(warnings).toEqual([expect.stringContaining('/x/CHANGELOG.md')])
  })
})

const release = (id: string, titles: string[] = ['A']): ChangelogRelease => ({
  date: id.slice(0, 10),
  id,
  items: titles.map((title) => ({ link: null, text: null, title })),
})

const RELEASES = [
  release('2026-12-03.2'),
  release('2026-12-03'),
  release('2026-11-20'),
  release('2026-11-01'),
]

describe('changelogPage', () => {
  test('gives the newest releases and where to continue', () => {
    expect(changelogPage(RELEASES, { limit: 2 })).toEqual({
      next_before: '2026-12-03',
      releases: RELEASES.slice(0, 2),
    })
  })

  test('continues before an id, and ends with null', () => {
    expect(changelogPage(RELEASES, { before: '2026-12-03', limit: 2 })).toEqual({
      next_before: null,
      releases: RELEASES.slice(2),
    })
    expect(changelogPage(RELEASES, { before: '2026-12-03.2', limit: 30 }).releases).toEqual(RELEASES.slice(1))
  })
})

describe('releaseNotification', () => {
  test('lists up to three titles and links the changelog page', () => {
    expect(releaseNotification(release('2026-12-03', ['A', 'B']))).toEqual({
      body: 'A · B',
      data: { release_id: '2026-12-03' },
      dedupe_key: 'release:2026-12-03',
      link: '/changelog',
      title: "What's new in Aurboda",
      type: 'release',
    })
  })

  test('counts the rest after three', () => {
    expect(releaseNotification(release('2026-12-03', ['A', 'B', 'C', 'D', 'E'])).body).toBe(
      'A · B · C and 2 more',
    )
  })
})

const announceDeps = (announced: string | null, releases = RELEASES) => {
  const raised: [string, string | undefined][] = []
  const stored: string[] = []
  const deps = {
    getAnnounced: async () => announced,
    listUsers: async () => ['alice', 'bob'],
    raiseBestEffort: async (user: string, input: { dedupe_key?: string }) => {
      raised.push([user, input.dedupe_key])
    },
    releases,
    setAnnounced: async (id: string) => {
      stored.push(id)
    },
  }
  return { deps, raised, stored }
}

describe('announceChangelog', () => {
  test('announces the newest section to every user, then stores it', async () => {
    const { deps, raised, stored } = announceDeps('2026-11-01')
    expect(await announceChangelog(deps)).toBe('announced')
    expect(raised).toEqual([
      ['alice', 'release:2026-12-03.2'],
      ['bob', 'release:2026-12-03.2'],
    ])
    expect(stored).toEqual(['2026-12-03.2'])
  })

  test('announces when nothing was announced before', async () => {
    const { deps, stored } = announceDeps(null)
    expect(await announceChangelog(deps)).toBe('announced')
    expect(stored).toEqual(['2026-12-03.2'])
  })

  test('does nothing when the newest section was already announced', async () => {
    const { deps, raised, stored } = announceDeps('2026-12-03.2')
    expect(await announceChangelog(deps)).toBe('unchanged')
    expect(raised).toEqual([])
    expect(stored).toEqual([])
  })

  test('does nothing without releases', async () => {
    const { deps, raised } = announceDeps(null, [])
    expect(await announceChangelog(deps)).toBe('none')
    expect(raised).toEqual([])
  })

  test('never throws: logs a failure and stores nothing', async () => {
    const errors: unknown[] = []
    const { deps, stored } = announceDeps(null)
    const result = await announceChangelog({
      ...deps,
      listUsers: async () => {
        throw new Error('db down')
      },
      log: (_message, error) => errors.push(error),
    })
    expect(result).toBe('unchanged')
    expect(stored).toEqual([])
    expect(errors).toHaveLength(1)
  })
})
