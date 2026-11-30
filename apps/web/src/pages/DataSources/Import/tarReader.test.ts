import { describe, expect, test } from 'vitest'

import { TOO_LARGE_TO_READ } from './archiveEntries'
import { readTar, type TarEntry } from './tarReader'
import { BLOCK, concat, END, header, member, padding, paxRecord } from './testTar'

const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const longGnuName = `Takeout/Fit/All Data/${'derived_com.google.heart_rate.bpm_'.repeat(5)}.json`
const paxName = 'Takeout/Fit/Daily activity metrics/2026-11-29 Göteborg.csv'
const prefixed = { name: 'derived_com.google.step_count.delta.json', prefix: 'Takeout/Fit/All Data' }
const blockSized = Uint8Array.from({ length: BLOCK }, (_, i) => i % 251)

/** One of each kind of header, then the end blocks and the zero padding of the last record. */
const sampleTar = (): Uint8Array =>
  concat([
    member({ name: 'Takeout/', type: '5' }, ''),
    member({ name: 'Takeout/archive_browser.html' }, '<html>index</html>'),
    member(prefixed, '{"Data Points":[]}'),
    member({ gnu: true, name: '././@LongLink', type: 'L' }, `${longGnuName}\0`),
    member({ gnu: true, name: longGnuName.slice(0, 100) }, 'long gnu name'),
    member({ name: 'PaxHeaders/global', type: 'g' }, paxRecord('comment', 'ignored')),
    member({ name: 'PaxHeaders/1', type: 'x' }, paxRecord('path', paxName)),
    member({ name: 'Takeout/Fit/Daily activity metrics/2026-11-29 G.csv' }, 'Date,Steps\n'),
    member({ name: 'Takeout/empty.txt' }, ''),
    member({ name: 'Takeout/block.bin' }, blockSized),
    member({ name: 'Takeout/link', type: '2' }, ''),
    member({ name: 'PaxHeaders/2', type: 'x' }, paxRecord('size', '5')),
    concat([header({ name: 'Takeout/pax-size.txt', size: 0 }), encode('sized'), padding(5)]),
    concat([
      header({
        name: 'Takeout/base256.txt',
        size: 3,
        sizeField: Uint8Array.from([0x80, ...Array.from({ length: 10 }, () => 0), 3]),
      }),
      encode('abc'),
      padding(3),
    ]),
    END,
    new Uint8Array(BLOCK * 6),
  ])

const streamOf = (bytes: Uint8Array, chunkSize: number): ReadableStream<Uint8Array> => {
  let offset = 0
  return new ReadableStream({
    pull: (controller) => {
      if (offset >= bytes.length) {
        controller.close()
        return
      }
      controller.enqueue(bytes.slice(offset, offset + chunkSize))
      offset += chunkSize
    },
  })
}

const expectedEntries = [
  ['Takeout/archive_browser.html', 18],
  ['Takeout/Fit/All Data/derived_com.google.step_count.delta.json', 18],
  [longGnuName, 13],
  [paxName, 11],
  ['Takeout/empty.txt', 0],
  ['Takeout/block.bin', BLOCK],
  ['Takeout/pax-size.txt', 5],
  ['Takeout/base256.txt', 3],
]

describe('readTar', () => {
  test.each([7, 512, 1000, 1 << 16])('lists the regular files, in chunks of %i bytes', async (chunkSize) => {
    const entries: [string, number][] = []
    for await (const entry of readTar(streamOf(sampleTar(), chunkSize))) {
      entries.push([entry.path, entry.size])
    }

    expect(entries).toEqual(expectedEntries)
  })

  test('reads the entries asked for and skips the rest', async () => {
    const read = new Map<string, Uint8Array>()
    for await (const entry of readTar(streamOf(sampleTar(), 300))) {
      if (entry.path.endsWith('.txt') || entry.path.endsWith('.bin') || entry.path === longGnuName) {
        read.set(entry.path, await entry.read())
      }
    }

    expect([...read.keys()]).toEqual([
      longGnuName,
      'Takeout/empty.txt',
      'Takeout/block.bin',
      'Takeout/pax-size.txt',
      'Takeout/base256.txt',
    ])
    expect(read.get('Takeout/block.bin')).toEqual(blockSized)
    expect(
      [longGnuName, 'Takeout/empty.txt', 'Takeout/pax-size.txt', 'Takeout/base256.txt'].map((path) =>
        decode(read.get(path) ?? new Uint8Array(0)),
      ),
    ).toEqual(['long gnu name', '', 'sized', 'abc'])
  })

  test('reads every entry, each one once however often it is asked for', async () => {
    const contents: string[] = []
    for await (const entry of readTar(streamOf(sampleTar(), 4096))) {
      const [first, second] = await Promise.all([entry.read(), entry.read()])
      expect(second).toBe(first)
      if (!entry.path.endsWith('.bin')) contents.push(decode(first))
    }

    expect(contents).toEqual([
      '<html>index</html>',
      '{"Data Points":[]}',
      'long gnu name',
      'Date,Steps\n',
      '',
      'sized',
      'abc',
    ])
  })

  test('an entry cannot be read once the next one is asked for', async () => {
    const entries: TarEntry[] = []
    for await (const entry of readTar(streamOf(sampleTar(), 1000))) entries.push(entry)

    await expect(entries[0].read()).rejects.toThrow('Already past')
  })

  test('an entry larger than the limit is listed, and reading it rejects', async () => {
    const tar = concat([
      member({ name: 'big.json' }, 'x'.repeat(10)),
      member({ name: 'small.json' }, '{}'),
      END,
    ])
    const seen: string[] = []
    for await (const entry of readTar(streamOf(tar, 100), { maxReadBytes: 5 })) {
      if (entry.path === 'big.json') await expect(entry.read()).rejects.toThrow(TOO_LARGE_TO_READ)
      else seen.push(decode(await entry.read()))
    }

    expect(seen).toEqual(['{}'])
  })

  test('ends at the end of the stream when the end blocks are missing', async () => {
    const tar = member({ name: 'only.txt' }, 'only')
    const paths: string[] = []
    for await (const entry of readTar(streamOf(tar, 100))) paths.push(entry.path)

    expect(paths).toEqual(['only.txt'])
  })

  test('a stream cut off inside a file, or bytes that are not a tar, fail', async () => {
    const cut = member({ name: 'cut.txt' }, 'x'.repeat(2000)).slice(0, BLOCK + 100)
    const notTar = encode('not a tar archive'.repeat(100))
    const readAll = async (bytes: Uint8Array) => {
      for await (const entry of readTar(streamOf(bytes, 64))) await entry.read()
    }

    await expect(readAll(cut)).rejects.toThrow('The archive ends in the middle of a file')
    await expect(readAll(notTar)).rejects.toThrow('Not a valid tar archive')
  })
})
