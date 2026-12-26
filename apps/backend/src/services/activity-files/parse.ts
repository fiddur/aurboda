import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

import type { ActivityFileReader, ParsedActivityFile } from './types.ts'

import { parseFitActivity } from './fit.ts'
import { parseGpx, parseTcx } from './xml.ts'

export type { ActivitySample, ParsedActivityFile } from './types.ts'

export const MAX_ACTIVITY_FILE_BYTES = 64 * 1024 * 1024

const gunzipOffThread = promisify(gunzip)

export const isGzip = (bytes: Uint8Array): boolean =>
  bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b

const isFit = (bytes: Uint8Array): boolean =>
  bytes.length >= 12 && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === '.FIT'

/** Inflates gzip to at most `maxBytes`, rejecting beyond it or on bytes that are no valid gzip. */
export const gunzipCapped = async (
  bytes: Uint8Array,
  maxBytes: number = MAX_ACTIVITY_FILE_BYTES,
): Promise<Uint8Array> => {
  try {
    return await gunzipOffThread(bytes, { maxOutputLength: maxBytes })
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new Error(`The file inflates to more than ${maxBytes} bytes`, { cause: error })
    }
    throw error
  }
}

export const assertWithinCap = (raw: Uint8Array, fileName: string, maxBytes: number): void => {
  if (raw.length > maxBytes) throw new Error(`${fileName} is larger than ${maxBytes} bytes`)
}

const XML_HEAD_CHARS = 4096

/**
 * The activity in a FIT, GPX or TCX file, gzipped or not, told apart by content rather than by name (Strava
 * stores GPX as `.bin` too). Null when the bytes hold no activity; rejects when they are over the size cap.
 */
export const parseActivityFileBytes = async (
  raw: Uint8Array,
  fileName: string,
  maxBytes: number = MAX_ACTIVITY_FILE_BYTES,
): Promise<ParsedActivityFile | null> => {
  assertWithinCap(raw, fileName, maxBytes)
  const bytes = isGzip(raw) ? await gunzipCapped(raw, maxBytes) : raw
  if (isFit(bytes)) return parseFitActivity(bytes)

  const xml = new TextDecoder().decode(bytes).trimStart()
  const head = xml.slice(0, XML_HEAD_CHARS)
  if (/<(?:[\w-]+:)?gpx[\s>]/.test(head)) return parseGpx(xml)
  if (/<(?:[\w-]+:)?TrainingCenterDatabase[\s>]/.test(head)) return parseTcx(xml)
  return null
}

export const readActivityFileInline: ActivityFileReader = async (
  raw,
  fileName,
  { keepFit = false, maxBytes } = {},
) => {
  const file = await parseActivityFileBytes(raw, fileName, maxBytes)
  if (!file || keepFit) return file
  const { fit: _fit, ...rest } = file
  return rest
}
