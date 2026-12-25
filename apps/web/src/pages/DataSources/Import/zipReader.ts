import {
  BlobReader,
  BlobWriter,
  configure,
  type Entry,
  type EntryGetDataOptions,
  ERR_ENCRYPTED,
  ERR_INVALID_AUTHENTICATION_CODE,
  ERR_INVALID_COMPRESSED_DATA,
  ERR_INVALID_CRC32,
  ERR_INVALID_PASSWORD,
  ERR_INVALID_UNCOMPRESSED_SIZE,
  type FileEntry,
  Uint8ArrayWriter,
  ZipReader,
} from '@zip.js/zip.js'

import type { ZipEntryLike, ZipLike } from './archiveEntries'

configure({ useWebWorkers: false })

/**
 * What reading an encrypted entry fails with when its password is wrong. A ZipCrypto password is checked by one
 * byte, so one wrong password in 256 passes the check and decrypts to garbage.
 */
const WRONG_PASSWORD_ERRORS = new Set([
  ERR_INVALID_AUTHENTICATION_CODE,
  ERR_INVALID_COMPRESSED_DATA,
  ERR_INVALID_CRC32,
  ERR_INVALID_PASSWORD,
  ERR_INVALID_UNCOMPRESSED_SIZE,
])

/** zip.js's errors for an encrypted entry, said so the person knows to give, or fix, the password. */
const passwordError = (error: unknown): unknown => {
  const message = error instanceof Error ? error.message : ''
  if (message === ERR_ENCRYPTED) {
    return new Error('This ZIP is encrypted: enter its password and choose it again.')
  }
  if (WRONG_PASSWORD_ERRORS.has(message)) return new Error('Wrong password for this ZIP.')
  return error
}

const readData = async <T>(
  entry: FileEntry,
  read: (options: EntryGetDataOptions) => Promise<T>,
): Promise<T> => {
  if (!entry.encrypted) return read({})
  try {
    return await read({ checkCrc32: true })
  } catch (error) {
    throw passwordError(error)
  }
}

/** An error can come at any point: ZipCrypto's one-byte check lets some wrong passwords start inflating. */
const streamData = (entry: FileEntry): ReadableStream<Uint8Array> => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  const sink = new WritableStream<Uint8Array>({
    close: () => writer.close(),
    write: (chunk) => writer.write(chunk),
  })
  readData(entry, (options) => entry.getData(sink, options)).catch((error) =>
    writer.abort(error).catch(() => {}),
  )
  return readable
}

const entryOf = (entry: Entry): ZipEntryLike => ({
  check: async () => {
    if (entry.directory || !entry.encrypted) return
    await readData(entry, () => entry.getData(new Uint8ArrayWriter(), { checkPasswordOnly: true }))
  },
  directory: entry.directory,
  open: async () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    return zipFromBlob(await readData(entry, (options) => entry.getData(new BlobWriter(), options)))
  },
  path: entry.filename,
  read: async () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    return readData(entry, (options) => entry.getData(new Uint8ArrayWriter(), options))
  },
  size: entry.uncompressedSize,
  stream: () => {
    if (entry.directory) throw new Error(`${entry.filename} is a folder`)
    return streamData(entry)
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
