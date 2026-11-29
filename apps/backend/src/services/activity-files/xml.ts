import { XMLParser } from 'fast-xml-parser'

import type { ActivitySample, ParsedActivityFile } from './types.ts'

import { parseIsoTime } from './iso-time.ts'

type XmlNode = Record<string, unknown>

const ARRAY_TAGS = new Set(['trk', 'trkseg', 'trkpt', 'Activity', 'Lap', 'Track', 'Trackpoint'])

const parser = new XMLParser({
  attributeNamePrefix: '@',
  ignoreAttributes: false,
  isArray: (tagName) => ARRAY_TAGS.has(tagName),
  parseAttributeValue: false,
  parseTagValue: false,
  removeNSPrefix: true,
})

const isNode = (value: unknown): value is XmlNode =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const child = (node: unknown, name: string): unknown => (isNode(node) ? node[name] : undefined)

const children = (node: unknown, name: string): XmlNode[] => {
  const value = child(node, name)
  return (Array.isArray(value) ? value : [value]).filter(isNode)
}

const text = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number') return String(value)
  if (isNode(value)) return text(value['#text'])
  return undefined
}

const number = (value: unknown): number | undefined => {
  const raw = text(value)
  if (raw === undefined) return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

const parseXmlTime = (value: unknown): Date | undefined => {
  const raw = text(value)
  return raw ? parseIsoTime(raw) : undefined
}

const byTime = (samples: ActivitySample[]): ActivitySample[] =>
  samples.toSorted((a, b) => a.time.getTime() - b.time.getTime())

const position = (lat: number | undefined, lon: number | undefined): Pick<ActivitySample, 'lat' | 'lon'> =>
  lat !== undefined &&
  lon !== undefined &&
  !(lat === 0 && lon === 0) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lon) <= 180
    ? { lat, lon }
    : {}

const parseXml = (xml: string): XmlNode => {
  const parsed: unknown = parser.parse(xml)
  return isNode(parsed) ? parsed : {}
}

const gpxSample = (point: XmlNode): ActivitySample | null => {
  const time = parseXmlTime(point.time)
  if (!time) return null
  const tpx = child(point.extensions, 'TrackPointExtension')
  return {
    ...position(number(point['@lat']), number(point['@lon'])),
    altitude: number(point.ele),
    cadence: number(child(tpx, 'cad')),
    heart_rate: number(child(tpx, 'hr')),
    power: number(child(point.extensions, 'power')),
    temperature: number(child(tpx, 'atemp')),
    time,
  }
}

/** Starts at `start` or the first sample, and ends at the later of `end` and the last sample. */
const withTimes = (
  file: Omit<ParsedActivityFile, 'start_time' | 'end_time'>,
  start?: Date,
  end?: Date,
): ParsedActivityFile => {
  const startTime = start ?? file.samples[0].time
  const endTime = [end, file.samples.at(-1)?.time].reduce<Date>(
    (latest, t) => (t && t > latest ? t : latest),
    startTime,
  )
  return { ...file, end_time: endTime, start_time: startTime }
}

/** The activity of a GPX file, or null when it has no timed track point. */
export const parseGpx = (xml: string): ParsedActivityFile | null => {
  const tracks = children(child(parseXml(xml), 'gpx'), 'trk')
  const samples = byTime(
    tracks.flatMap((trk) =>
      children(trk, 'trkseg').flatMap((seg) => children(seg, 'trkpt').flatMap((pt) => gpxSample(pt) ?? [])),
    ),
  )
  if (samples.length === 0) return null
  return withTimes({ format: 'gpx', name: text(tracks[0]?.name), samples, sport: text(tracks[0]?.type) })
}

const tcxSample = (point: XmlNode): ActivitySample | null => {
  const time = parseXmlTime(point.Time)
  if (!time) return null
  const tpx = child(point.Extensions, 'TPX')
  return {
    ...position(
      number(child(point.Position, 'LatitudeDegrees')),
      number(child(point.Position, 'LongitudeDegrees')),
    ),
    altitude: number(point.AltitudeMeters),
    cadence: number(point.Cadence) ?? number(child(tpx, 'RunCadence')),
    distance: number(point.DistanceMeters),
    heart_rate: number(child(point.HeartRateBpm, 'Value')),
    power: number(child(tpx, 'Watts')),
    speed: number(child(tpx, 'Speed')),
    time,
  }
}

const sum = (values: (number | undefined)[]): number | undefined => {
  const present = values.filter((v): v is number => v !== undefined)
  return present.length > 0 ? present.reduce((a, b) => a + b, 0) : undefined
}

/**
 * The first activity of a TCX file, or null when it has no timed track point. Its end is the later of the
 * last track point and the laps' total time after the start.
 */
export const parseTcx = (xml: string): ParsedActivityFile | null => {
  const activity = children(child(parseXml(xml), 'TrainingCenterDatabase'), 'Activities')
    .flatMap((activities) => children(activities, 'Activity'))
    .at(0)
  if (!activity) return null
  const laps = children(activity, 'Lap')
  const samples = byTime(
    laps
      .flatMap((lap) => children(lap, 'Track').flatMap((track) => children(track, 'Trackpoint')))
      .flatMap((point) => tcxSample(point) ?? []),
  )
  if (samples.length === 0) return null

  const start = parseXmlTime(activity.Id) ?? parseXmlTime(laps[0]?.['@StartTime'])
  const lapSeconds = sum(laps.map((lap) => number(lap.TotalTimeSeconds)))
  const lapEnd = start && lapSeconds !== undefined ? new Date(start.getTime() + lapSeconds * 1000) : undefined
  const lastDistance = samples.findLast((s) => s.distance !== undefined)?.distance
  return withTimes(
    {
      calories: sum(laps.map((lap) => number(lap.Calories))),
      distance_meters: lastDistance ?? sum(laps.map((lap) => number(lap.DistanceMeters))),
      format: 'tcx',
      samples,
      sport: text(activity['@Sport']),
    },
    start,
    lapEnd,
  )
}
