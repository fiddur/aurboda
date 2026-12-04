import { BlobReader, BlobWriter, configure, type Entry, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js'

import type { ZipEntryLike, ZipLike } from './archiveEntries'

configure({ useWebWorkers: false })

const entryOf = (entry: Entry): ZipEntryLike => ({
  directory: entry.directory,
  open: async () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    return zipFromBlob(await entry.getData(new BlobWriter()))
  },
  path: entry.filename,
  read: async () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    return entry.getData(new Uint8ArrayWriter())
  },
  size: entry.uncompressedSize,
  stream: () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    entry.getData(writable).catch(() => {})
    return readable
  },
})

/** A ZIP read in place from a file or blob: only the entries asked for are inflated. */
export const zipFromBlob = (blob: Blob): ZipLike => {
  const reader = new ZipReader(new BlobReader(blob))
  return { entries: async () => (await reader.getEntries()).map(entryOf) }
}
