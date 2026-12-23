import { type ArchiveImportSourceInfo, archiveItemRank, classifyArchivePath } from '@aurboda/api-spec'

import { type ArchiveEntries, type ArchiveFile, listArchiveEntries, type ZipLike } from './archiveEntries'
import { readTar } from './tarReader'
import { zipFromBlob } from './zipReader'

export interface ArchiveListing {
  /** The index files, ready to read. */
  index: ArchiveFile[]
  items: { path: string; size: number }[]
}

export interface ReadOptions {
  /** Bytes of the archive file read so far, and its size; called where the archive is read in order (tar). */
  onProgress?: (read: number, size: number) => void
  signal?: AbortSignal
}

export interface ArchiveSource {
  list: (info: ArchiveImportSourceInfo, options?: ReadOptions) => Promise<ArchiveListing>
  /**
   * Hands each wanted item to `onFile`, awaiting it before going on, so the reader keeps no more than the
   * receiver takes. The file can be read only until `onFile` settles. Needs `list` first.
   */
  readItems: (
    wanted: Set<string>,
    onFile: (file: ArchiveFile) => Promise<void>,
    options?: ReadOptions,
  ) => Promise<void>
  /** Rejects, saying why, when the archive's password does not open what it lists. Needs `list` first. */
  checkReadable?: () => Promise<void>
}

/** A ZIP: read in place, the items in the order of the item pattern each matches first. */
export const zipArchive = (zip: ZipLike): ArchiveSource => {
  let listed: { entries: ArchiveEntries; info: ArchiveImportSourceInfo } | null = null
  return {
    checkReadable: async () => {
      if (!listed) throw new Error('The archive is not listed yet')
      await listed.entries.items[0]?.check?.()
    },
    list: async (info, { signal } = {}) => {
      signal?.throwIfAborted()
      const entries = await listArchiveEntries(zip, info)
      listed = { entries, info }
      return { index: entries.index, items: entries.items.map(({ path, size }) => ({ path, size })) }
    },
    readItems: async (wanted, onFile, { signal } = {}) => {
      if (!listed) throw new Error('The archive is not listed yet')
      const { entries, info } = listed
      const ranked = entries.items
        .filter((file) => wanted.has(file.path))
        .map((file) => ({ file, rank: archiveItemRank(info, file.path) }))
        .sort((a, b) => a.rank - b.rank)
      for (const { file } of ranked) {
        signal?.throwIfAborted()
        await onFile(file)
      }
    },
  }
}

/** The file's bytes, counting them for `onProgress` and erroring when the signal aborts. */
const countedStream = (
  file: Blob,
  { onProgress, signal }: ReadOptions,
): ReadableStream<Uint8Array<ArrayBuffer>> => {
  let read = 0
  return file.stream().pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform: (chunk, controller) => {
        signal?.throwIfAborted()
        read += chunk.length
        onProgress?.(read, file.size)
        controller.enqueue(chunk)
      },
    }),
  )
}

const normalizedPath = (path: string): string => path.replace(/^(?:\.\/)+/, '')

/**
 * A tar, gzipped or not: read in order, once to list it (keeping the index files) and once more to read the
 * wanted items. Items come in archive order. A ZIP inside it is a file like any other.
 */
export const tarArchive = (file: Blob, gzip: boolean): ArchiveSource => {
  const entries = (options: ReadOptions) => {
    const bytes = countedStream(file, options)
    return readTar(gzip ? bytes.pipeThrough(new DecompressionStream('gzip')) : bytes)
  }
  return {
    list: async (info, options = {}) => {
      const listing: ArchiveListing = { index: [], items: [] }
      for await (const entry of entries(options)) {
        const path = normalizedPath(entry.path)
        const kind = classifyArchivePath(info, path)
        if (kind === 'index') {
          const bytes = await entry.read()
          listing.index.push({ path, read: async () => bytes, size: entry.size })
        } else if (kind === 'item') {
          listing.items.push({ path, size: entry.size })
        }
      }
      return listing
    },
    readItems: async (wanted, onFile, options = {}) => {
      const left = new Set(wanted)
      if (left.size === 0) return
      for await (const entry of entries(options)) {
        const path = normalizedPath(entry.path)
        if (!left.delete(path)) continue
        await onFile({ path, read: entry.read, size: entry.size })
        if (left.size === 0) return
      }
    },
  }
}

export type ArchiveFormat = 'zip' | 'gzip' | 'tar'

const ZIP_HEADS = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
]
const GZIP_HEAD = [0x1f, 0x8b]
const USTAR = [...'ustar'].map((char) => char.charCodeAt(0))
const USTAR_OFFSET = 257

const hasAt = (bytes: Uint8Array, expected: number[], offset = 0): boolean =>
  expected.every((byte, i) => bytes[offset + i] === byte)

/** The format of an archive by its first bytes (a ZIP that is empty starts with its end record). */
export const archiveFormat = (head: Uint8Array): ArchiveFormat | null => {
  if (ZIP_HEADS.some((zipHead) => hasAt(head, zipHead))) return 'zip'
  if (hasAt(head, GZIP_HEAD)) return 'gzip'
  if (hasAt(head, USTAR, USTAR_OFFSET)) return 'tar'
  return null
}

/** `password` is for an encrypted ZIP; a .tgz has none. */
export const openArchive = async (file: Blob, password?: string): Promise<ArchiveSource> => {
  const format = archiveFormat(new Uint8Array(await file.slice(0, 512).arrayBuffer()))
  if (format === 'zip') return zipArchive(zipFromBlob(file, password))
  if (format === 'gzip' || format === 'tar') return tarArchive(file, format === 'gzip')
  throw new Error('Not a ZIP or a .tgz archive')
}
