import { describe, expect, test, vi } from 'vitest'

import {
  countXmlSources,
  decodeXmlEntities,
  keepHealthElement,
  splitXml,
  textOf,
  xmlElementReader,
} from './xmlSplit'

const HEAD = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 13 -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary|ClinicalRecord)*)>
<!ATTLIST HealthData
  locale CDATA #REQUIRED
>
<!ATTLIST Record
  type          CDATA #REQUIRED
  unit          CDATA #IMPLIED
  value         CDATA #IMPLIED
  sourceName    CDATA #REQUIRED
>
]>
<HealthData locale="en_SE">
 <ExportDate value="2025-06-02 08:00:00 +0200"/>
 <Me HKCharacteristicTypeIdentifierDateOfBirth="1980-01-01"/>
`

const record = (source: string, value: number) =>
  `<Record type="HKQuantityTypeIdentifierHeartRate" sourceName="${source}" unit="count/min" startDate="2025-06-01 09:00:00 +0200" endDate="2025-06-01 09:00:00 +0200" value="${value}"/>`

const WORKOUT = `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" sourceName="Fredrik’s Apple Watch" startDate="2025-06-01 09:00:00 +0200" endDate="2025-06-01 09:30:00 +0200">
  <MetadataEntry key="HKIndoorWorkout" value="0"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" average="146" unit="count/min"/>
  <WorkoutRoute sourceName="Fredrik’s Apple Watch">
   <FileReference path="/workout-routes/route_2025-06-01_9.00am.gpx"/>
  </WorkoutRoute>
 </Workout>`

const SUMMARY = `<ActivitySummary dateComponents="2025-06-01" activeEnergyBurned="512"/>`

const QUOTED = `<Record type="HKCategoryTypeIdentifierMindfulSession" sourceName="Calm &amp; &lt;Co&gt;" note='a > b' startDate="2025-06-01 21:00:00 +0200" endDate="2025-06-01 21:10:00 +0200"/>`

const CORRELATION = `<Correlation type="HKCorrelationTypeIdentifierBloodPressure" sourceName="Omron" startDate="2025-06-01 08:00:00 +0200" endDate="2025-06-01 08:00:00 +0200">
  <Record type="HKQuantityTypeIdentifierBloodPressureSystolic" sourceName="Omron" unit="mmHg" startDate="2025-06-01 08:00:00 +0200" endDate="2025-06-01 08:00:00 +0200" value="120"/>
 </Correlation>`

const DOCUMENT = `${HEAD} ${record('Watch', 60)}
 ${WORKOUT}
 <!-- a comment with <Record> in it -->
 ${CORRELATION}
 ${QUOTED}
 ${record('iPhone', 61)}
 ${SUMMARY}
</HealthData>
`

/** The text cut every `size` characters. */
const piecesOf = (text: string, size: number): string[] =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size))

async function* iterate(pieces: string[]) {
  for (const piece of pieces) yield piece
}

const collect = async (parts: AsyncIterable<string>) => {
  const all: string[] = []
  for await (const part of parts) all.push(part)
  return all
}

const elementsOf = (pieces: string[]) => {
  const reader = xmlElementReader()
  const found = pieces.flatMap((piece) => reader.push(piece))
  reader.end()
  return { found, root: reader.root() }
}

describe('xmlElementReader', () => {
  test('hands over each element under the root whole, past the declaration, its subset and comments', () => {
    const { found, root } = elementsOf([DOCUMENT])

    expect(root).toBe('HealthData')
    expect(found.map((element) => [element.name, element.source])).toEqual([
      ['ExportDate', undefined],
      ['Me', undefined],
      ['Record', 'Watch'],
      ['Workout', 'Fredrik’s Apple Watch'],
      ['Correlation', 'Omron'],
      ['Record', 'Calm & <Co>'],
      ['Record', 'iPhone'],
      ['ActivitySummary', undefined],
    ])
    expect(found[3].text).toBe(WORKOUT)
    expect(found[5].text).toBe(QUOTED)
  })

  test.each([1, 2, 7, 64, 1000])('finds the same elements however the text is cut (every %i)', (size) => {
    const whole = elementsOf([DOCUMENT]).found
    expect(elementsOf(piecesOf(DOCUMENT, size)).found).toEqual(whole)
  })

  test('throws at the end when the text stops in the middle of an element', () => {
    const reader = xmlElementReader()
    reader.push(DOCUMENT.slice(0, DOCUMENT.indexOf('<WorkoutStatistics')))
    expect(() => reader.end()).toThrow('The XML ends in the middle of an element')
  })

  test('throws when markup does not end', () => {
    const reader = xmlElementReader()
    expect(() => reader.push(`<HealthData><Record value="${'x'.repeat(1024 * 1024 + 10)}`)).toThrow(
      'Not XML: markup that does not end',
    )
  })

  test('hands over an element cut across pieces once it is whole', () => {
    const reader = xmlElementReader()
    reader.push(`<HealthData>${record('Watch', 60).repeat(1000)}<Rec`)
    expect(reader.push(`ord sourceName="A"/>`)).toEqual([
      { name: 'Record', source: 'A', text: '<Record sourceName="A"/>' },
    ])
  })
})

describe('splitXml', () => {
  const keepAll = keepHealthElement(new Set())

  test('cuts the records, workouts and activity summaries into parts wrapped in the root, in document order', async () => {
    const parts = await collect(splitXml(iterate(piecesOf(DOCUMENT, 5)), { keep: keepAll, maxElements: 2 }))

    expect(parts).toEqual([
      `<HealthData>\n${record('Watch', 60)}\n${WORKOUT}\n</HealthData>\n`,
      `<HealthData>\n${QUOTED}\n${record('iPhone', 61)}\n</HealthData>\n`,
      `<HealthData>\n${SUMMARY}\n</HealthData>\n`,
    ])
  })

  test('cuts a part before it grows past maxChars, a larger element making a part of its own', async () => {
    const big = record('Watch', 1).length
    const text = `<HealthData>${record('Watch', 1)}${WORKOUT}${record('Watch', 2)}${record('Watch', 3)}</HealthData>`

    const parts = await collect(splitXml(iterate([text]), { keep: keepAll, maxChars: big * 2 + 2 }))

    expect(parts.map((part) => part.split('\n').filter((line) => line.startsWith('<Record')).length)).toEqual(
      [1, 0, 2],
    )
    expect(parts[1]).toContain(WORKOUT)
  })

  test('leaves out the sources not kept', async () => {
    const parts = await collect(
      splitXml(iterate([DOCUMENT]), { keep: keepHealthElement(new Set(['Watch', 'Calm & <Co>'])) }),
    )

    expect(parts).toEqual([`<HealthData>\n${WORKOUT}\n${record('iPhone', 61)}\n${SUMMARY}\n</HealthData>\n`])
  })

  test('makes no part when nothing is kept, and fails on a document that is cut short', async () => {
    expect(await collect(splitXml(iterate([DOCUMENT]), { keep: () => false }))).toEqual([])
    await expect(collect(splitXml(iterate([DOCUMENT.slice(0, -20)]), { keep: keepAll }))).rejects.toThrow(
      'The XML ends in the middle of an element',
    )
  })
})

describe('countXmlSources', () => {
  test('counts the records and workouts of each source', async () => {
    const counts = await countXmlSources(iterate(piecesOf(DOCUMENT, 13)))

    expect([...counts]).toEqual([
      ['Watch', 1],
      ['Fredrik’s Apple Watch', 1],
      ['Calm & <Co>', 1],
      ['iPhone', 1],
    ])
  })
})

describe('decodeXmlEntities', () => {
  test('decodes the named and numeric entities and leaves others as they are', () => {
    expect(decodeXmlEntities('a &amp; b &#8217; &#x2019; &quot;&apos; &nbsp; &#xFFFFFFF;')).toBe(
      'a & b ’ ’ "\' &nbsp; &#xFFFFFFF;',
    )
  })
})

describe('textOf', () => {
  test('decodes UTF-8 cut inside a character', async () => {
    const bytes = new TextEncoder().encode('Fredrik’s Watch')
    const cut = bytes.indexOf(0xe2) + 1
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(bytes.slice(0, cut))
        controller.enqueue(bytes.slice(cut))
        controller.close()
      },
    })

    expect((await collect(textOf(stream))).join('')).toBe('Fredrik’s Watch')
  })

  test('cancels the stream when stopped early', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled = true
      },
      pull: (controller) => controller.enqueue(new TextEncoder().encode('<a/>')),
    })

    for await (const text of textOf(stream)) {
      expect(text).toBe('<a/>')
      break
    }
    await vi.waitFor(() => expect(cancelled).toBe(true))
  })
})
