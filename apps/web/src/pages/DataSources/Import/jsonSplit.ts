/** The largest part a split JSON file is cut into, before gzip and base64. */
export const ARCHIVE_IMPORT_JSON_PART_BYTES = 4 * 1024 * 1024

const OPEN_OBJECT = 0x7b
const CLOSE_OBJECT = 0x7d
const OPEN_ARRAY = 0x5b
const CLOSE_ARRAY = 0x5d
const QUOTE = 0x22
const BACKSLASH = 0x5c
const COMMA = 0x2c
const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf]

const isSpace = (byte: number): boolean => byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09

/** How each byte outside a string changes the nesting depth. */
const NESTING = new Int8Array(256)
NESTING[OPEN_OBJECT] = 1
NESTING[OPEN_ARRAY] = 1
NESTING[CLOSE_OBJECT] = -1
NESTING[CLOSE_ARRAY] = -1

/** The index just past the string whose opening quote is at `start`, or -1 when it does not end. */
const stringEnd = (bytes: Uint8Array, start: number): number => {
  for (let quote = bytes.indexOf(QUOTE, start + 1); quote >= 0; quote = bytes.indexOf(QUOTE, quote + 1)) {
    let backslashes = 0
    while (bytes[quote - 1 - backslashes] === BACKSLASH) backslashes++
    if (backslashes % 2 === 0) return quote + 1
  }
  return -1
}

/** Where the first array that is a value of the top-level object opens, or -1. */
const findArray = (bytes: Uint8Array): number => {
  let i = BYTE_ORDER_MARK.every((byte, k) => bytes[k] === byte) ? BYTE_ORDER_MARK.length : 0
  while (isSpace(bytes[i])) i++
  if (bytes[i] !== OPEN_OBJECT) return -1
  let depth = 0
  for (; i < bytes.length; i++) {
    const byte = bytes[i]
    if (byte === QUOTE) {
      i = stringEnd(bytes, i) - 1
      if (i < 0) return -1
    } else if (byte === OPEN_ARRAY && depth === 1) {
      return i
    } else if ((depth += NESTING[byte]) === 0) {
      return -1
    }
  }
  return -1
}

interface ArrayElements {
  /** Where each element starts, and where it ends (exclusive), spaces around it left out. */
  starts: number[]
  ends: number[]
  close: number
}

/** The elements of the array opening at `open`, or null when it does not close. */
const arrayElements = (bytes: Uint8Array, open: number): ArrayElements | null => {
  const starts: number[] = []
  const ends: number[] = []
  let depth = 0
  let start = -1
  let end = -1
  for (let i = open + 1; i < bytes.length; i++) {
    const byte = bytes[i]
    if (isSpace(byte)) continue
    if (depth === 0 && (byte === COMMA || byte === CLOSE_ARRAY)) {
      if (start >= 0) {
        starts.push(start)
        ends.push(end)
      }
      if (byte === CLOSE_ARRAY) return { close: i, ends, starts }
      start = -1
      continue
    }
    if (start < 0) start = i
    if (byte === QUOTE) {
      i = stringEnd(bytes, i) - 1
      if (i < 0) return null
    } else if ((depth += NESTING[byte]) < 0) {
      return null
    }
    end = i + 1
  }
  return null
}

const concat = (...chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * Cuts a JSON object holding one large array into parts, each the object with a slice of the array, at most
 * `maxPartBytes` long unless a single element is longer. Reads the UTF-8 bytes without parsing them. The first
 * array that is a value of the top-level object is split; a file without one, or no larger than a part, is one
 * part, the bytes as they are.
 */
export const splitJsonArray = (bytes: Uint8Array, maxPartBytes: number): Uint8Array[] => {
  if (bytes.length <= maxPartBytes) return [bytes]
  const open = findArray(bytes)
  const elements = open < 0 ? null : arrayElements(bytes, open)
  if (!elements) return [bytes]
  const { close, ends, starts } = elements
  const fixed = open + 1 + (bytes.length - close)
  const ranges: [number, number][] = []
  let first = 0
  for (let k = 1; k < starts.length; k++) {
    if (fixed + ends[k] - starts[first] > maxPartBytes) {
      ranges.push([starts[first], ends[k - 1]])
      first = k
    }
  }
  if (starts.length > 0) ranges.push([starts[first], ends[starts.length - 1]])
  if (ranges.length <= 1) return [bytes]
  const prefix = bytes.subarray(0, open + 1)
  const suffix = bytes.subarray(close)
  return ranges.map(([start, end]) => concat(prefix, bytes.subarray(start, end), suffix))
}
