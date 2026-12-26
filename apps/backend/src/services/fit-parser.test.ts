import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { fitHeaderProblem, parseFitBuffer, sportActivity } from './fit-parser.ts'

describe('parseFitBuffer', () => {
  it('parses a QZ treadmill FIT file', async () => {
    const buf = await readFile(join(__dirname, '__fixtures__/sample.fit'))
    const activities = await parseFitBuffer(buf)

    expect(activities).toHaveLength(1)
    const act = activities[0]

    // QZ file has sport=running, sub_sport=virtual_activity → running_treadmill
    expect(act.activity_type).toBe('running_treadmill')
    expect(act.start_time).toBeInstanceOf(Date)
    expect(act.end_time).toBeInstanceOf(Date)
    expect(act.end_time.getTime()).toBeGreaterThan(act.start_time.getTime())
    expect(act.title).toContain('Running Treadmill')
    expect(act.data.calories).toBe(76)
    expect(act.data.distance_meters).toBe(813.19)
    expect(act.data.source_detail).toBe('fit_import')
  })

  it('extracts time series records', async () => {
    const buf = await readFile(join(__dirname, '__fixtures__/sample.fit'))
    const [act] = await parseFitBuffer(buf)

    // The sample file has 628 records; not all will have non-zero values
    expect(act.timeSeries.length).toBeGreaterThan(0)

    const metrics = new Set(act.timeSeries.map((p) => p.metric))
    // Sample file should have at least power and speed records
    expect(metrics.has('power')).toBe(true)
    expect(metrics.has('speed')).toBe(true)

    // Every time series point should have a valid timestamp
    for (const point of act.timeSeries) {
      expect(point.time).toBeInstanceOf(Date)
      expect(point.value).toBeGreaterThan(0)
    }
  })

  it('throws for empty buffer', async () => {
    await expect(parseFitBuffer(Buffer.alloc(0))).rejects.toEqual(
      new Error('File too small to be a FIT file'),
    )
  })

  it('refuses a header that declares more data than the file holds, without parsing it', async () => {
    const started = performance.now()
    await expect(parseFitBuffer(Buffer.from('Just a plain text file.\n'))).rejects.toEqual(
      new Error('Not a FIT file: incorrect header size'),
    )
    const header = Buffer.alloc(14)
    header[0] = 14
    header.writeUInt32LE(0x7fffffff, 4)
    header.write('.FIT', 8, 'latin1')
    await expect(parseFitBuffer(header)).rejects.toEqual(
      new Error('The FIT file is shorter than its header says'),
    )
    expect(performance.now() - started).toBeLessThan(1000)
  })
})

describe('fitHeaderProblem', () => {
  const header = (size: number, dataLength: number, mark = '.FIT'): Buffer => {
    const bytes = Buffer.alloc(size)
    bytes[0] = size
    bytes.writeUInt32LE(dataLength, 4)
    bytes.write(mark, 8, 'latin1')
    return bytes
  }

  it('accepts the sample file', async () => {
    expect(fitHeaderProblem(await readFile(join(__dirname, '__fixtures__/sample.fit')))).toBeNull()
  })

  it.each([
    ['fewer than 12 bytes', Buffer.from('hi\n'), 'File too small to be a FIT file'],
    [
      'a header size that is neither 12 nor 14',
      Buffer.alloc(40, 0x20),
      'Not a FIT file: incorrect header size',
    ],
    ['no .FIT mark', header(12, 0, 'RIFF'), "Not a FIT file: missing '.FIT' in the header"],
    ['a declared length past the end', header(14, 1), 'The FIT file is shorter than its header says'],
    ['a declared length of 4 GB', header(12, 0xffffffff), 'The FIT file is shorter than its header says'],
  ])('refuses %s', (_case, bytes, problem) => {
    expect(fitHeaderProblem(bytes)).toBe(problem)
  })

  it('accepts a header whose data fits the file', () => {
    expect(fitHeaderProblem(Buffer.concat([header(12, 4), Buffer.alloc(6)]))).toBeNull()
  })
})

describe('sportActivity', () => {
  it.each([
    ['running', undefined, 'running'],
    ['running', 'treadmill', 'running_treadmill'],
    ['running', 'virtualActivity', 'running_treadmill'],
    ['cycling', 'virtualActivity', 'biking_stationary'],
    ['cycling', 'indoorCycling', 'biking_stationary'],
    ['cycling', 'road', 'biking'],
    ['eBiking', undefined, 'biking'],
    ['swimming', 'openWater', 'swimming_open_water'],
    ['Running', undefined, 'running'],
    ['Biking', undefined, 'biking'],
    ['Other', undefined, 'exercise'],
    ['hiking', undefined, 'hiking'],
    ['fitness_equipment', undefined, 'exercise'],
    [undefined, undefined, 'exercise'],
  ])('maps %s / %s to %s', (sport, subSport, type) => {
    expect(sportActivity(sport, subSport, 60).activity_type).toBe(type)
  })

  it('titles the activity by its sport and duration', () => {
    expect(sportActivity('cycling', 'virtualActivity', 5400).title).toBe('Biking Stationary 1h 30min')
    expect(sportActivity('Other', undefined, 1500).title).toBe('Other Workout 25min')
  })
})
