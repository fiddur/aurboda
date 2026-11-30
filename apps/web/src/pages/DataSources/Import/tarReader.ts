import { MAX_READ_BYTES, TOO_LARGE_TO_READ } from './archiveEntries'

export interface TarEntry {
  path: string
  size: number
  /** The entry's bytes, read from the stream; only until the next entry is asked for. */
  read: () => Promise<Uint8Array>
}

const BLOCK = 512
const decoder = new TextDecoder()

const truncated = () => new Error('The archive ends in the middle of a file')

/** Reads a stream a given number of bytes at a time, copying only the bytes asked for. */
const byteReader = (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader()
  let chunk: Uint8Array = new Uint8Array(0)
  let offset = 0

  const pull = async (): Promise<boolean> => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return false
      if (value.length > 0) {
        chunk = value
        offset = 0
        return true
      }
    }
  }

  /** Hands the next `length` bytes to `use`, a run at a time; answers how many there were. */
  const consume = async (length: number, use?: (run: Uint8Array, at: number) => void): Promise<number> => {
    let done = 0
    while (done < length) {
      if (offset >= chunk.length && !(await pull())) break
      const count = Math.min(length - done, chunk.length - offset)
      use?.(chunk.subarray(offset, offset + count), done)
      offset += count
      done += count
    }
    return done
  }

  /** The next `length` bytes, and how many of them the stream had. */
  const take = async (length: number): Promise<{ bytes: Uint8Array; got: number }> => {
    const bytes = new Uint8Array(length)
    const got = await consume(length, (run, at) => bytes.set(run, at))
    return { bytes, got }
  }

  return {
    /** The next header block, or null at the end of the stream. */
    block: async (): Promise<Uint8Array | null> => {
      const { bytes, got } = await take(BLOCK)
      if (got === 0) return null
      if (got < BLOCK) throw truncated()
      return bytes
    },
    close: () => reader.cancel().catch(() => {}),
    /** Skips `length` bytes; with `lenient`, the stream may end before. */
    skip: async (length: number, lenient = false) => {
      if ((await consume(length)) < length && !lenient) throw truncated()
    },
    take: async (length: number): Promise<Uint8Array> => {
      const { bytes, got } = await take(length)
      if (got < length) throw truncated()
      return bytes
    },
  }
}

const padding = (size: number): number => (BLOCK - (size % BLOCK)) % BLOCK

/** A NUL-terminated text field. */
const text = (bytes: Uint8Array, start = 0, length = bytes.length): string => {
  const field = bytes.subarray(start, start + length)
  const end = field.indexOf(0)
  return decoder.decode(end < 0 ? field : field.subarray(0, end))
}

/** An octal number field, or a base-256 one (GNU, for sizes of 8 GiB and more) when the high bit is set. */
const numeric = (block: Uint8Array, start: number, length: number): number => {
  if (block[start] & 0x80) {
    if (block[start] === 0xff) return Number.NaN
    let value = block[start] & 0x7f
    for (let i = start + 1; i < start + length; i++) value = value * 256 + block[i]
    return value
  }
  const digits = text(block, start, length).trim()
  return digits ? Number.parseInt(digits, 8) : 0
}

/** The stored checksum is the sum of the header's bytes, its own field counted as spaces. */
const checksumMatches = (block: Uint8Array): boolean => {
  const stored = numeric(block, 148, 8)
  let unsigned = 0
  let signed = 0
  for (let i = 0; i < BLOCK; i++) {
    const byte = i >= 148 && i < 156 ? 0x20 : block[i]
    unsigned += byte
    signed += byte > 127 ? byte - 256 : byte
  }
  return stored === unsigned || stored === signed
}

const isZeroBlock = (block: Uint8Array): boolean => block.every((byte) => byte === 0)

/** The size field of a header, once its checksum shows it is one. */
const headerSize = (block: Uint8Array): number => {
  const size = checksumMatches(block) ? numeric(block, 124, 12) : Number.NaN
  if (!Number.isSafeInteger(size)) throw new Error('Not a valid tar archive')
  return size
}

/** The path of a header: a POSIX ustar header may keep its start in `prefix` (GNU uses those bytes otherwise). */
const headerPath = (block: Uint8Array): string => {
  const name = text(block, 0, 100)
  const prefix = text(block, 257, 6) === 'ustar' ? text(block, 345, 155) : ''
  return prefix ? `${prefix}/${name}` : name
}

/** The `<length> <key>=<value>\n` records of a pax extended header. */
const paxRecords = (data: Uint8Array): Record<string, string> => {
  const records: Record<string, string> = {}
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(0x20, at)
    const length = space < 0 ? Number.NaN : Number(decoder.decode(data.subarray(at, space)))
    if (!Number.isInteger(length) || length <= space - at) break
    const record = decoder.decode(data.subarray(space + 1, at + length - 1))
    const equals = record.indexOf('=')
    if (equals > 0) records[record.slice(0, equals)] = record.slice(equals + 1)
    at += length
  }
  return records
}

const REGULAR_TYPES = new Set(['0', '\0'])
/** A pax global header, and a GNU long link name: neither is a file, nor changes the path of the next one. */
const META_TYPES = new Set(['g', 'K'])

interface Overrides {
  path?: string
  size?: string
}

/**
 * The regular files of a tar stream, in order. An entry not read is skipped when the next one is asked for,
 * so a large archive is read once without holding more than the entry being read. GNU long names and pax
 * extended headers (`path`, `size`) apply to the entry after them; directories, links and the like are
 * skipped. Reading an entry larger than `maxReadBytes` rejects with `TOO_LARGE_TO_READ`.
 */
export async function* readTar(
  stream: ReadableStream<Uint8Array>,
  { maxReadBytes = MAX_READ_BYTES }: { maxReadBytes?: number } = {},
): AsyncGenerator<TarEntry, void, undefined> {
  const bytes = byteReader(stream)
  let next: Overrides = {}
  try {
    for (let block = await bytes.block(); block && !isZeroBlock(block); block = await bytes.block()) {
      const type = String.fromCharCode(block[156])
      const ownSize = headerSize(block)
      if (type === 'L' || type === 'x') {
        const data = await bytes.take(ownSize)
        await bytes.skip(padding(ownSize), true)
        next = type === 'L' ? { ...next, path: text(data) } : { ...next, ...paxRecords(data) }
        continue
      }
      if (META_TYPES.has(type)) {
        await bytes.skip(ownSize)
        await bytes.skip(padding(ownSize), true)
        continue
      }
      const path = next.path ?? headerPath(block)
      const size = next.size === undefined ? ownSize : Number(next.size)
      next = {}
      if (!REGULAR_TYPES.has(type) || path.endsWith('/')) {
        await bytes.skip(size)
        await bytes.skip(padding(size), true)
        continue
      }
      const state: { passed: boolean; reading?: Promise<Uint8Array> } = { passed: false }
      yield {
        path,
        read: () => {
          if (size > maxReadBytes) return Promise.reject(new Error(TOO_LARGE_TO_READ))
          state.reading ??= state.passed
            ? Promise.reject(new Error(`Already past ${path} in the archive`))
            : bytes.take(size)
          return state.reading
        },
        size,
      }
      state.passed = true
      if (state.reading) await state.reading
      else await bytes.skip(size)
      await bytes.skip(padding(size), true)
    }
  } finally {
    await bytes.close()
  }
}
