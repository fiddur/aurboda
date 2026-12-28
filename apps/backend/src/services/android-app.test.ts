import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { readAndroidApp } from './android-app.ts'

const APK = 'the bytes of an apk'
const VERSION = JSON.stringify({
  downloadUrl: 'https://example.com/aurboda.apk',
  releaseNotes: 'Built from commit abc (beta)',
  versionCode: 2670,
  versionName: '1.0.2670',
})

let dir: string
let warnings: string[]

const write = async (files: Record<string, string>) => {
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content)
}
const read = () => readAndroidApp(dir, (message) => warnings.push(message))

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'aurboda-apk-'))
  warnings = []
})
afterEach(() => rm(dir, { force: true, recursive: true }))

describe('readAndroidApp', () => {
  test('tells the version, size and hash of the APK', async () => {
    await write({ 'aurboda.apk': APK, 'version.json': VERSION })
    expect(await read()).toEqual({
      app: {
        sha256: createHash('sha256').update(APK).digest('hex'),
        size_bytes: APK.length,
        version_code: 2670,
        version_name: '1.0.2670',
      },
      file: path.join(dir, 'aurboda.apk'),
    })
    expect(warnings).toEqual([])
  })

  test.each([
    ['neither file', {}],
    ['no version.json', { 'aurboda.apk': APK }],
    ['no APK', { 'version.json': VERSION }],
  ])('carries none, silently, with %s', async (_, files) => {
    await write(files)
    expect(await read()).toBeNull()
    expect(warnings).toEqual([])
  })

  test.each([
    ['a version.json that is not JSON', { 'aurboda.apk': APK, 'version.json': '{' }],
    ['a version.json of null', { 'aurboda.apk': APK, 'version.json': 'null' }],
    ['a version.json without a version code', { 'aurboda.apk': APK, 'version.json': '{"versionName":"1"}' }],
    ['an empty APK', { 'aurboda.apk': '', 'version.json': VERSION }],
  ])('carries none and warns once with %s', async (_, files) => {
    await write(files)
    expect(await read()).toBeNull()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/^⚠️ No Android app read from /)
  })
})
