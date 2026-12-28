import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'

import { verifiedDownload } from './verified-download.ts'

const good = Buffer.from('the jar')
const sha256 = createHash('sha256').update(good).digest('hex')
const urls = ['https://first.test/a.jar', 'https://second.test/a.jar']

const server = (answers: Record<string, () => Response>) => {
  const asked: string[] = []
  const fetchUrl = async (url: string): Promise<Response> => {
    asked.push(url)
    return answers[url]()
  }
  return { asked, fetchUrl }
}

describe('verifiedDownload', () => {
  let dir: string
  let path: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'verified-download-'))
    path = join(dir, 'cache', 'a.jar')
  })
  afterEach(() => rm(dir, { recursive: true }))

  test('stores the file of the first source and leaves nothing else', async () => {
    const { asked, fetchUrl } = server({ [urls[0]]: () => new Response(good) })
    await verifiedDownload({ fetchUrl, path, sha256, urls })
    assert.deepEqual(await readFile(path), good)
    assert.deepEqual(await readdir(dirname(path)), ['a.jar'])
    assert.deepEqual(asked, [urls[0]])
  })

  test('asks nobody when the stored file has the checksum', async () => {
    await mkdir(dirname(path))
    await writeFile(path, good)
    const { asked, fetchUrl } = server({})
    await verifiedDownload({ fetchUrl, path, sha256, urls })
    assert.deepEqual(asked, [])
  })

  test('replaces a stored file with another checksum', async () => {
    await mkdir(dirname(path))
    await writeFile(path, 'tampered')
    const { fetchUrl } = server({ [urls[0]]: () => new Response(good) })
    await verifiedDownload({ fetchUrl, path, sha256, urls })
    assert.deepEqual(await readFile(path), good)
  })

  for (const [name, first] of [
    ['is rate limited', () => new Response('slow down', { status: 429 })],
    ['sends another file', () => new Response('tampered')],
    [
      'cannot be reached',
      () => {
        throw new TypeError('fetch failed')
      },
    ],
  ] as const) {
    test(`goes on to the next source when the first ${name}`, async () => {
      const { asked, fetchUrl } = server({ [urls[0]]: first, [urls[1]]: () => new Response(good) })
      await verifiedDownload({ fetchUrl, path, sha256, urls })
      assert.deepEqual(await readFile(path), good)
      assert.deepEqual(asked, urls)
    })
  }

  test('stores nothing when no source has the file, and says why for each', async () => {
    const { fetchUrl } = server({
      [urls[0]]: () => new Response('slow down', { status: 429 }),
      [urls[1]]: () => new Response('tampered'),
      'https://third.test/a.jar': () => {
        throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND third.test') })
      },
      'https://fourth.test/a.jar': () => {
        const cause = Object.assign(new Error('gone'), { code: 'ECONNREFUSED', message: '' })
        throw new TypeError('fetch failed', { cause })
      },
    })
    const sources = [...urls, 'https://third.test/a.jar', 'https://fourth.test/a.jar']
    await assert.rejects(verifiedDownload({ fetchUrl, path, sha256, urls: sources }), (error: Error) => {
      assert.match(error.message, /first\.test\/a\.jar: HTTP 429/)
      assert.match(error.message, /second\.test\/a\.jar: SHA-256 is [0-9a-f]{64}/)
      assert.match(error.message, /third\.test\/a\.jar: fetch failed \(getaddrinfo ENOTFOUND third\.test\)/)
      assert.match(error.message, /fourth\.test\/a\.jar: fetch failed \(ECONNREFUSED\)/)
      return true
    })
    await assert.rejects(readFile(path), { code: 'ENOENT' })
  })
})
