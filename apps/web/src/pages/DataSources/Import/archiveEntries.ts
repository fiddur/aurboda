import { type ArchiveImportSourceInfo, classifyArchivePath } from '@aurboda/api-spec'

/** A file larger than this is not read into memory: it is counted skipped instead. */
export const MAX_READ_BYTES = 1024 ** 3
export const TOO_LARGE_TO_READ = 'Too large to read in the browser'

export interface ArchiveFile {
  path: string
  size: number
  read: () => Promise<Uint8Array>
  /** The bytes a piece at a time, where the archive can hand them over so, however large the file. */
  stream?: () => ReadableStream<Uint8Array>
  /** Rejects, saying why, when the entry is encrypted and the archive's password does not open it. */
  check?: () => Promise<void>
}

export interface ZipEntryLike {
  path: string
  directory: boolean
  size: number
  read: () => Promise<Uint8Array>
  stream?: () => ReadableStream<Uint8Array>
  /** Rejects, saying why, when the entry is encrypted and the archive's password does not open it. */
  check?: () => Promise<void>
  /** The entry opened as a ZIP of its own. */
  open: () => Promise<ZipLike>
}

export interface ZipLike {
  entries: () => Promise<ZipEntryLike[]>
}

export interface ArchiveEntries {
  index: ArchiveFile[]
  items: ArchiveFile[]
}

/** The file's bytes as a stream: a piece at a time where the archive can, else read whole first. */
export const fileStream = (file: ArchiveFile): ReadableStream<Uint8Array> =>
  file.stream?.() ??
  new ReadableStream({
    start: async (controller) => {
      controller.enqueue(await file.read())
      controller.close()
    },
  })

const matchesAny = (patterns: string[], path: string): boolean =>
  patterns.some((pattern) => new RegExp(pattern, 'i').test(path))

/**
 * The files of an archive the source reads, as index files and item files. Entries matching the source's
 * `nested_zip_paths` are opened as ZIPs, their files' paths `<outer path>/<inner path>`.
 */
export const listArchiveEntries = async (
  zip: ZipLike,
  info: ArchiveImportSourceInfo,
  prefix = '',
): Promise<ArchiveEntries> => {
  const found: ArchiveEntries = { index: [], items: [] }
  for (const entry of await zip.entries()) {
    if (entry.directory) continue
    const path = `${prefix}${entry.path.replaceAll('\\', '/')}`
    if (matchesAny(info.nested_zip_paths, path)) {
      const nested = await listArchiveEntries(await entry.open(), info, `${path}/`)
      found.index.push(...nested.index)
      found.items.push(...nested.items)
      continue
    }
    const kind = classifyArchivePath(info, path)
    const file = { check: entry.check, path, read: entry.read, size: entry.size, stream: entry.stream }
    if (kind === 'index') found.index.push(file)
    else if (kind === 'item') found.items.push(file)
  }
  return found
}
