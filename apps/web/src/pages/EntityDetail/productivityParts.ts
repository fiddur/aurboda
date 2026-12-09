import type { BrowserSegment, ProductivityPart } from '@aurboda/api-spec'

/** The stored part of the segment's site that holds the segment's rounded start. */
export const partForSegment = (
  parts: ProductivityPart[] | undefined,
  segment: Pick<BrowserSegment, 'hostname' | 'offset_sec'>,
): ProductivityPart | undefined => {
  const offset = Math.round(segment.offset_sec)
  return parts?.find(
    (part) =>
      part.context === segment.hostname &&
      part.offset_sec <= offset &&
      offset < part.offset_sec + part.duration_sec,
  )
}
