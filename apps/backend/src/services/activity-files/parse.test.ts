import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'

import { parseIsoTime } from './iso-time.ts'
import { parseActivityFileBytes } from './parse.ts'

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(import.meta.dirname, '__fixtures__', name)))
const sampleFit = (): Uint8Array =>
  new Uint8Array(readFileSync(join(import.meta.dirname, '..', '__fixtures__', 'sample.fit')))
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text)

const withoutFit = <T extends { fit?: unknown }>(parsed: T | null) => {
  if (!parsed) return parsed
  const { fit: _fit, ...rest } = parsed
  return rest
}

describe('parseActivityFileBytes', () => {
  test('reads a Strava GPX with heart rate and cadence', async () => {
    const parsed = await parseActivityFileBytes(fixture('strava-run.gpx'), 'activities/1.gpx')

    expect(parsed).toMatchObject({
      end_time: new Date('2025-05-12T08:54:10Z'),
      format: 'gpx',
      name: 'Lunch Run',
      sport: 'running',
      start_time: new Date('2025-05-12T08:54:00Z'),
    })
    expect(parsed?.samples).toHaveLength(3)
    expect(parsed?.samples[1]).toEqual({
      altitude: 12.8,
      cadence: 82,
      heart_rate: 112,
      lat: 59.33008,
      lon: 18.06015,
      power: undefined,
      temperature: undefined,
      time: new Date('2025-05-12T08:54:05Z'),
    })
  })

  test('reads a GPX named .bin, on one line, with offsets without a colon and undeclared prefixes', async () => {
    const parsed = await parseActivityFileBytes(fixture('oura.bin'), 'activities/2.bin')

    expect(parsed).toMatchObject({
      end_time: new Date('2023-10-16T10:43:25.160Z'),
      format: 'gpx',
      name: 'Testing',
      sport: '1',
      start_time: new Date('2023-10-16T09:57:56Z'),
    })
    expect(parsed?.samples.map((s) => s.heart_rate)).toEqual([124, 125, 99])
    expect(parsed?.samples[1].time).toEqual(new Date('2023-10-16T09:57:59.500Z'))
    expect(parsed?.samples[2]).toMatchObject({ altitude: undefined, lat: 59.3102, lon: 18.0704 })
  })

  test('reads a TCX with leading whitespace, speed, watts and cadence; laps add up', async () => {
    const parsed = await parseActivityFileBytes(fixture('ride.tcx'), 'activities/3.tcx')

    expect(parsed).toMatchObject({
      calories: 180,
      distance_meters: 3010,
      end_time: new Date('2024-04-02T16:15:00Z'),
      format: 'tcx',
      sport: 'Biking',
      start_time: new Date('2024-04-02T16:00:00Z'),
    })
    expect(parsed?.samples[1]).toEqual({
      altitude: 31,
      cadence: 85,
      distance: 55,
      heart_rate: 110,
      lat: 59.3404,
      lon: 18.051,
      power: 210,
      speed: 6.1,
      time: new Date('2024-04-02T16:00:10Z'),
    })
  })

  test('reads a TCX of a session without positions (heart rate only)', async () => {
    const parsed = await parseActivityFileBytes(fixture('weight-training.tcx'), 'activities/4.tcx')

    expect(parsed).toMatchObject({
      calories: 608,
      distance_meters: 0,
      end_time: new Date('2026-01-28T09:44:37Z'),
      format: 'tcx',
      sport: 'Other',
      start_time: new Date('2026-01-28T08:40:10Z'),
    })
    expect(parsed?.samples.map((s) => s.heart_rate)).toEqual([71, 74, 90])
    expect(parsed?.samples.every((s) => s.lat === undefined)).toBe(true)
  })

  test('reads a FIT file with its session', async () => {
    const parsed = await parseActivityFileBytes(sampleFit(), 'activities/5.fit')

    expect(withoutFit(parsed)).toMatchObject({
      calories: 76,
      distance_meters: 813.19,
      end_time: new Date('2026-04-02T08:13:19Z'),
      format: 'fit',
      sport: 'running',
      start_time: new Date('2026-04-02T08:03:00Z'),
    })
    expect(parsed?.samples).toHaveLength(628)
    expect(parsed?.fit?.sessions).toHaveLength(1)
  })

  test.each([
    ['strava-run.gpx', fixture],
    ['oura.bin', fixture],
    ['ride.tcx', fixture],
    ['weight-training.tcx', fixture],
    ['sample.fit', () => sampleFit()],
  ])('reads %s gzipped the same as plain', async (name, load) => {
    const plain = load(name)
    expect(withoutFit(await parseActivityFileBytes(new Uint8Array(gzipSync(plain)), `${name}.gz`))).toEqual(
      withoutFit(await parseActivityFileBytes(plain, name)),
    )
  })

  test('drops track points without a time and sorts by time', async () => {
    const gpx = `<gpx><trk><trkseg>
      <trkpt lat="1" lon="2"><time>2024-01-01T00:00:10Z</time></trkpt>
      <trkpt lat="1" lon="2"></trkpt>
      <trkpt lat="1" lon="2"><time>not a time</time></trkpt>
      <trkpt lat="1" lon="2"><time>2024-01-01T00:00:05Z</time></trkpt>
    </trkseg></trk></gpx>`

    const parsed = await parseActivityFileBytes(bytesOf(gpx), 'x.gpx')

    expect(parsed?.samples.map((s) => s.time.toISOString())).toEqual([
      '2024-01-01T00:00:05.000Z',
      '2024-01-01T00:00:10.000Z',
    ])
    expect(parsed?.start_time).toEqual(new Date('2024-01-01T00:00:05Z'))
  })

  test.each([
    ['plain text', bytesOf('hello')],
    ['a GPX without track points', bytesOf('<?xml version="1.0"?><gpx><metadata/></gpx>')],
    ['a TCX without activities', bytesOf('<TrainingCenterDatabase><Activities/></TrainingCenterDatabase>')],
    ['a broken FIT header', new Uint8Array([14, 16, 0, 0, 0, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54, 0, 0])],
    ['gzipped plain text', new Uint8Array(gzipSync(bytesOf('hello')))],
  ])('%s is no activity', async (_name, bytes) => {
    expect(await parseActivityFileBytes(bytes, 'x')).toBeNull()
  })

  test('rejects when gzip inflates past the cap, or the input is over it', async () => {
    const big = new Uint8Array(gzipSync(Buffer.alloc(10_000, 'a')))

    await expect(parseActivityFileBytes(big, 'x.gz', 5_000)).rejects.toThrow(
      /inflates to more than 5000 bytes/,
    )
    await expect(parseActivityFileBytes(fixture('ride.tcx'), 'ride.tcx', 100)).rejects.toThrow(
      /larger than 100 bytes/,
    )
  })
})

describe('parseIsoTime', () => {
  test.each([
    ['2023-10-16T09:57:56+0000', '2023-10-16T09:57:56.000Z'],
    ['2023-10-16T10:43:25.160+0000', '2023-10-16T10:43:25.160Z'],
    ['2023-10-16T11:43:25+01:00', '2023-10-16T10:43:25.000Z'],
    ['2023-10-16T09:57:56Z', '2023-10-16T09:57:56.000Z'],
    ['2023-10-16T09:57:56', '2023-10-16T09:57:56.000Z'],
    ['2019-03-04 07:12:34', '2019-03-04T07:12:34.000Z'],
  ])('%s is %s', (raw, iso) => {
    expect(parseIsoTime(raw)?.toISOString()).toBe(iso)
  })

  test('rejects what is no ISO time', () => {
    expect(parseIsoTime('Mar 4, 2019')).toBeUndefined()
    expect(parseIsoTime('2019-02-30T00:00:00Z')).toBeUndefined()
  })
})
