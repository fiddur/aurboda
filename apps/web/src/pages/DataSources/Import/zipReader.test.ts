import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, test } from 'vitest'

import { fileStream, type ZipEntryLike } from './archiveEntries'
import { textOf } from './xmlSplit'
import { zipFromBlob } from './zipReader'

const zipOf = async (
  files: Record<string, string>,
  options: { level?: number; password?: string; zipCrypto?: boolean } = {},
): Promise<Blob> => {
  const writer = new ZipWriter(new BlobWriter('application/zip'), options)
  for (const [path, text] of Object.entries(files)) await writer.add(path, new TextReader(text))
  return writer.close()
}

const streamed = (entry: ZipEntryLike): Promise<string> => new Response(fileStream(entry)).text()

describe('zipFromBlob', () => {
  test('streams an entry a piece at a time, and reads it whole', async () => {
    const xml = `<HealthData>${'<Record sourceName="Watch"/>'.repeat(50_000)}</HealthData>`
    const zip = zipFromBlob(await zipOf({ 'apple_health_export/export.xml': xml }))

    const [entry] = await zip.entries()
    const pieces: string[] = []
    for await (const piece of textOf(fileStream(entry))) pieces.push(piece)

    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.join('')).toBe(xml)
    expect(new TextDecoder().decode(await entry.read())).toBe(xml)
  })

  test('a stream cancelled early leaves the ZIP readable', async () => {
    const zip = zipFromBlob(await zipOf({ 'a.xml': 'x'.repeat(2_000_000), 'b.xml': 'b' }))
    const [a, b] = await zip.entries()

    const reader = fileStream(a).getReader()
    await reader.read()
    await reader.cancel()

    expect(new TextDecoder().decode(await b.read())).toBe('b')
  })

  test.each([
    ['AES', false],
    ['ZipCrypto', true],
  ])('reads a %s-encrypted entry with its password', async (_name, zipCrypto) => {
    const blob = await zipOf({ 'data/firestore.json': '[]' }, { password: 'secret', zipCrypto })
    const [entry] = await zipFromBlob(blob, 'secret').entries()
    expect(new TextDecoder().decode(await entry.read())).toBe('[]')
  })

  test('says an encrypted entry needs a password, or that the one given is wrong', async () => {
    const blob = await zipOf({ 'data/firestore.json': '[]' }, { password: 'secret', zipCrypto: true })

    const [unlocked] = await zipFromBlob(blob).entries()
    await expect(unlocked.read()).rejects.toThrow(
      'This ZIP is encrypted: enter its password and choose it again.',
    )

    const [wrong] = await zipFromBlob(blob, 'guess').entries()
    await expect(wrong.read()).rejects.toThrow('Wrong password for this ZIP.')
  })

  test.each([
    ['AES', false],
    ['ZipCrypto', true],
  ])('streams a %s-encrypted entry, or says why not', async (_name, zipCrypto) => {
    const blob = await zipOf({ 'data/firestore.json': '[]' }, { password: 'secret', zipCrypto })
    const stream = async (password?: string) => streamed((await zipFromBlob(blob, password).entries())[0])

    await expect(stream('secret')).resolves.toBe('[]')
    await expect(stream('guess')).rejects.toThrow('Wrong password for this ZIP.')
    await expect(stream()).rejects.toThrow('This ZIP is encrypted: enter its password and choose it again.')
  })

  test.each([
    ['AES', false],
    ['ZipCrypto', true],
  ])('checks the password of a %s-encrypted entry without reading it', async (_name, zipCrypto) => {
    const blob = await zipOf({ 'data/firestore.json': '[]' }, { password: 'secret', zipCrypto })
    const check = async (password?: string) => (await zipFromBlob(blob, password).entries())[0].check?.()

    await expect(check('secret')).resolves.toBeUndefined()
    await expect(check()).rejects.toThrow('This ZIP is encrypted: enter its password and choose it again.')
    // ZipCrypto lets one wrong password in 256 pass, so not every one of these need be refused.
    const refused = await Promise.allSettled(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(check))
    expect(refused).toContainEqual({ reason: new Error('Wrong password for this ZIP.'), status: 'rejected' })
  })

  test('checks an entry that is not encrypted, whatever the password', async () => {
    const blob = await zipOf({ 'a.json': '[1]' })
    for (const password of [undefined, 'secret']) {
      const [entry] = await zipFromBlob(blob, password).entries()
      await expect(entry.check?.()).resolves.toBeUndefined()
    }
  })

  test.each([
    ['deflated', undefined],
    ['stored', 0],
  ])('says so when a wrong password passes the check of a %s ZipCrypto entry', async (_name, level) => {
    const blob = await zipOf(
      { 'data/firestore.json': '[1, 2, 3]'.repeat(100) },
      { level, password: 'secret', zipCrypto: true },
    )
    const passing = async () => {
      for (let i = 0; i < 6000; i++) {
        const [entry] = await zipFromBlob(blob, `guess-${i}`).entries()
        try {
          await entry.check?.()
          return entry
        } catch {
          continue
        }
      }
      throw new Error('No wrong password passed the check')
    }

    const entry = await passing()
    await expect(entry.read()).rejects.toThrow('Wrong password for this ZIP.')
    await expect(streamed(entry)).rejects.toThrow('Wrong password for this ZIP.')
  })

  test('a password is ignored by a ZIP that is not encrypted', async () => {
    const [entry] = await zipFromBlob(await zipOf({ 'a.json': '[1]' }), 'secret').entries()
    expect(new TextDecoder().decode(await entry.read())).toBe('[1]')
  })
})
