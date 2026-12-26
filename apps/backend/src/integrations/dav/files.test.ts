import { describe, expect, test } from 'vitest'

import { FILES_HOME_PATH, listingXml, SPORT_FOLDER_XML } from './files.fixtures.ts'
import { folderUrl, parseFolderListing } from './files.ts'

const HOME = FILES_HOME_PATH

const pathsIn = (hrefs: string[], home = HOME, folder = '/Sport') =>
  parseFolderListing(
    listingXml([
      { folder: true, href: `${home}/Sport/` },
      ...hrefs.map((href) => ({ folder: href.endsWith('/'), href })),
    ]),
    home,
    folder,
  )?.entries.map(({ path }) => path)

describe('parseFolderListing', () => {
  test('reads what Nextcloud answers', () => {
    const listing = {
      entries: [
        { etag: '"7c3f"', is_folder: true, name: '2026 år', path: '/Sport/2026 år/', size: undefined },
        {
          etag: '"3ea686d7a799476f3c1932ec0f6717b3"',
          is_folder: false,
          name: 'morning.fit',
          path: '/Sport/morning.fit',
          size: 1,
        },
      ],
      etag: '"6b2efde41284b"',
    }
    expect(parseFolderListing(SPORT_FOLDER_XML, HOME, '/Sport')).toEqual(listing)
    expect(parseFolderListing(SPORT_FOLDER_XML, `${HOME}/`, '/Sport/')).toEqual(listing)
  })

  test('reads the files home itself', () => {
    const xml = listingXml([
      { etag: 'root', folder: true, href: `${HOME}/` },
      { folder: true, href: `${HOME}/Sport/` },
      { href: `${HOME}/a.fit`, size: 5 },
    ])
    expect(parseFolderListing(xml, HOME, '/')).toMatchObject({
      entries: [
        { name: 'Sport', path: '/Sport/' },
        { name: 'a.fit', path: '/a.fit', size: 5 },
      ],
      etag: '"root"',
    })
  })

  test('decodes names, and the prefix of a server in a subdirectory', () => {
    expect(pathsIn([`${HOME}/Sport/Me &amp; you%20%231.gpx`])).toEqual(['/Sport/Me & you #1.gpx'])
    const home = '/nextcloud/remote.php/dav/files/alice%40example.org'
    expect(pathsIn([`${home}/Sport/a.fit`], home)).toEqual(['/Sport/a.fit'])
  })

  test('keeps only what is directly in the folder', () => {
    expect(
      pathsIn([
        `${HOME}/Sport/a.fit`,
        `${HOME}/Sport/Rides/deep.fit`,
        `${HOME}/other.fit`,
        `${HOME}/Sports/b.fit`,
        `${HOME}2/Sport/c.fit`,
        `${HOME}/Sport/../d.fit`,
        `${HOME}/Sport/%2e%2e/e.fit`,
        `${HOME}/Sport/./`,
        'https://evil.example.com/f.fit',
      ]),
    ).toEqual(['/Sport/a.fit'])
  })

  test.each([
    ['no multistatus', '<html>Hello</html>'],
    ['no XML', 'x'],
    ['nothing of the folder', listingXml([{ href: `${HOME}/Sport/a.fit` }])],
    ['a file', listingXml([{ href: `${HOME}/Sport` }])],
  ])('answers null for %s', (_what, xml) => {
    expect(parseFolderListing(xml, HOME, '/Sport')).toBeNull()
  })
})

describe('folderUrl', () => {
  const home = 'https://cloud.example.org/remote.php/dav/files/alice'

  test('encodes each segment', () => {
    expect(folderUrl(home, '/')).toBe(`${home}/`)
    expect(folderUrl(home, '/Sport/2026 år/')).toBe(`${home}/Sport/2026%20%C3%A5r/`)
    expect(folderUrl(home, '/Sport/a#1?.fit')).toBe(`${home}/Sport/a%231%3F.fit`)
  })

  test.each(['/../bob/x', '/a/./b', '/a//b', '/..', '//'])('refuses %s', (path) => {
    expect(() => folderUrl(home, path)).toThrow('Not a path below the files')
  })
})
