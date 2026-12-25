import sharp from 'sharp'

import { deleteIcon, insertIcon } from '../db/icons.ts'
import { MAX_UPLOAD_PIXELS, uploadedImage } from './avatar.ts'
import { sanitizeSvg } from './svg-sanitize.ts'

const MAX_ICON_BYTES = 256 * 1024
const MAX_ICON_PIXELS = 256

const SVG_TYPE = 'image/svg+xml'

const ALLOWED_CONTENT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', SVG_TYPE])

export const isAllowedContentType = (contentType: string): boolean => ALLOWED_CONTENT_TYPES.has(contentType)

export type IconRefusal = 'unsupported' | 'too_large' | 'unreadable'

export interface IconError extends Error {
  icon_refusal: IconRefusal
}

const iconError = (icon_refusal: IconRefusal, message: string): IconError =>
  Object.assign(new Error(message), { icon_refusal })

const unreadable = (): IconError => iconError('unreadable', 'The picture could not be read')

export const isIconError = (err: unknown): err is IconError => err instanceof Error && 'icon_refusal' in err

const RASTER_TYPES = {
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
} as const

type RasterFormat = keyof typeof RASTER_TYPES

const isRasterFormat = (format: string | undefined): format is RasterFormat =>
  format !== undefined && format in RASTER_TYPES

const detectFormat = async (buffer: Buffer): Promise<string | undefined> => {
  try {
    return (await uploadedImage(buffer).metadata()).format
  } catch {
    return undefined
  }
}

/**
 * The SVG without anything but static drawing, or null when it cannot be read before or after.
 * Reading it first also refuses most deep nesting before the sanitizer spends its time on it.
 */
export const sanitizedSvgIcon = async (buffer: Buffer): Promise<Buffer | null> => {
  if ((await detectFormat(buffer)) !== 'svg') return null
  const svg = await sanitizeSvg(buffer.toString('utf8')).catch(() => null)
  if (svg === null) return null
  const sanitized = Buffer.from(svg)
  return (await detectFormat(sanitized)) === 'svg' ? sanitized : null
}

const processSvg = async (buffer: Buffer): Promise<{ data: Buffer; content_type: string }> => {
  if (buffer.length > MAX_ICON_BYTES) {
    throw iconError('too_large', `SVG exceeds ${MAX_ICON_BYTES} bytes (${buffer.length} bytes)`)
  }
  const data = await sanitizedSvgIcon(buffer)
  if (!data) throw unreadable()
  return { content_type: SVG_TYPE, data }
}

const shrink = (buffer: Buffer, format: RasterFormat): Promise<Buffer> => {
  const resized = sharp(buffer, {
    animated: format === 'gif' || format === 'png',
    limitInputPixels: MAX_UPLOAD_PIXELS,
  }).resize(MAX_ICON_PIXELS, MAX_ICON_PIXELS, { fit: 'inside', withoutEnlargement: true })

  const encoded = {
    gif: () => resized.gif(),
    jpeg: () => resized.jpeg({ quality: 80 }),
    png: () => resized.png({ compressionLevel: 9 }),
    webp: () => resized.webp({ quality: 80 }),
  }[format]()

  return encoded.toBuffer().catch(() => {
    throw unreadable()
  })
}

/**
 * Process an uploaded icon. The returned type is the one detected in the bytes, not the claimed one.
 * - SVG: sanitized, at most 256KB
 * - Raster: kept as it is up to 256KB, otherwise resized to fit 256×256, keeping GIF and PNG animation
 *
 * Throws an `IconError` for an unsupported type, a picture that cannot be read, or one that cannot be
 * compressed to fit within 256KB.
 */
export const processIcon = async (
  buffer: Buffer,
  contentType: string,
): Promise<{ data: Buffer; content_type: string }> => {
  if (!isAllowedContentType(contentType)) {
    throw iconError('unsupported', `Unsupported content type: ${contentType}`)
  }

  if (contentType === SVG_TYPE) return processSvg(buffer)

  const format = await detectFormat(buffer)
  if (format === 'svg') return processSvg(buffer)
  if (!isRasterFormat(format)) throw unreadable()

  if (buffer.length <= MAX_ICON_BYTES) {
    return { content_type: RASTER_TYPES[format], data: buffer }
  }

  const processed = await shrink(buffer, format)

  if (processed.length > MAX_ICON_BYTES) {
    throw iconError(
      'too_large',
      `Image still exceeds ${MAX_ICON_BYTES} bytes after resize (${processed.length} bytes)`,
    )
  }

  return { content_type: RASTER_TYPES[format], data: processed }
}

/**
 * Returns the icon UUID.
 */
export const processAndStoreIcon = async (
  user: string,
  buffer: Buffer,
  contentType: string,
): Promise<string> => {
  const processed = await processIcon(buffer, contentType)
  return insertIcon(user, processed.content_type, processed.data)
}

export const removeIcon = async (user: string, id: string): Promise<boolean> => deleteIcon(user, id)
