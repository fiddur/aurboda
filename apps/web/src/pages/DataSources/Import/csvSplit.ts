/** The largest part a split CSV file is cut into: about 6,000 scrobbles, which a slow server answers well inside a proxy's timeout. */
export const ARCHIVE_IMPORT_CSV_PART_BYTES = 1024 * 1024

const QUOTE = 0x22
const LINE_FEED = 0x0a

/** Where each line ends (just past its line feed, a CRLF's carriage return kept with it), outside quotes. */
const lineEnds = (bytes: Uint8Array): number[] => {
  const ends: number[] = []
  let quoted = false
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]
    if (byte === QUOTE) quoted = !quoted
    else if (byte === LINE_FEED && !quoted) ends.push(i + 1)
  }
  return ends
}

const concat = (head: Uint8Array, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(head.length + body.length)
  out.set(head)
  out.set(body, head.length)
  return out
}

/**
 * Cuts a CSV file with a header row into parts, each the header line followed by whole rows in file order, at most
 * `maxPartBytes` long unless a single row is longer. A row is cut only at a line end outside quotes, so a quoted
 * field holding a line break stays whole; line ends are kept as written. A file no larger than a part, or with
 * nothing after its header, is one part, the bytes as they are.
 */
export const splitCsvRows = (bytes: Uint8Array, maxPartBytes: number): Uint8Array[] => {
  if (bytes.length <= maxPartBytes) return [bytes]
  const ends = lineEnds(bytes)
  if (ends.length === 0) return [bytes]
  const header = bytes.subarray(0, ends[0])
  const rowEnds = ends.slice(1)
  if ((rowEnds.at(-1) ?? ends[0]) < bytes.length) rowEnds.push(bytes.length)

  const ranges: [number, number][] = []
  let start = ends[0]
  let previous = start
  for (const end of rowEnds) {
    if (previous > start && header.length + end - start > maxPartBytes) {
      ranges.push([start, previous])
      start = previous
    }
    previous = end
  }
  if (previous > start) ranges.push([start, previous])
  if (ranges.length <= 1) return [bytes]
  return ranges.map(([from, to]) => concat(header, bytes.subarray(from, to)))
}
