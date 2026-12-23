import {
  BlobReader,
  BlobWriter,
  configure,
  type Entry,
  ERR_ENCRYPTED,
  ERR_INVALID_PASSWORD,
  Uint8ArrayWriter,
  ZipReader,
} from '@zip.js/zip.js'

import type { ZipEntryLike, ZipLike } from './archiveEntries'

configure({ useWebWorkers: false })

/** zip.js's errors for an encrypted entry, said so the person knows to give, or fix, the password. */
const passwordError = (error: unknown): unknown => {
  const message = error instanceof Error ? error.message : undefined
  if (message === ERR_ENCRYPTED) {
    return new Error('This ZIP is encrypted: enter its password and choose it again.')
  }
  if (message === ERR_INVALID_PASSWORD) return new Error('Wrong password for this ZIP.')
  return error
}

const readData = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read()
  } catch (error) {
    throw passwordError(error)
  }
}

const entryOf = (entry: Entry): ZipEntryLike => ({
  directory: entry.directory,
  open: async () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    return zipFromBlob(await readData(() => entry.getData(new BlobWriter())))
  },
  path: entry.filename,
  read: async () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    return readData(() => entry.getData(new Uint8ArrayWriter()))
  },
  size: entry.uncompressedSize,
  stream: () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    entry.getData(writable).catch(() => {})
    return readable
  },
})

/**
 * A ZIP read in place from a file or blob: only the entries asked for are inflated. `password` decrypts its
 * encrypted entries (ZipCrypto or AES); a ZIP inside it is opened without one.
 */
export const zipFromBlob = (blob: Blob, password?: string): ZipLike => {
  const reader = new ZipReader(new BlobReader(blob), password ? { password } : {})
  return { entries: async () => (await reader.getEntries()).map(entryOf) }
}
