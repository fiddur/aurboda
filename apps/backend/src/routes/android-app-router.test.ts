import express from 'express'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import supertest from 'supertest'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { type CarriedAndroidApp, readAndroidApp } from '../services/android-app.ts'
import { createAndroidAppRouter } from './android-app-router.ts'

const APK = Buffer.from('PK the bytes of an apk')
const URL_PATH = '/android/aurboda.apk'

let dir: string
let carried: CarriedAndroidApp | null

const request = (app: CarriedAndroidApp | null) => {
  const httpd = express()
  httpd.use('/android', createAndroidAppRouter(app))
  return supertest(httpd)
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'aurboda-apk-'))
  await writeFile(path.join(dir, 'aurboda.apk'), APK)
  await writeFile(path.join(dir, 'version.json'), '{"versionCode":7,"versionName":"1.0.7"}')
  carried = await readAndroidApp(dir)
})
afterAll(() => rm(dir, { force: true, recursive: true }))

describe('GET /android/aurboda.apk', () => {
  test('sends the APK as a download, without authentication', async () => {
    const res = await request(carried).get(URL_PATH).responseType('blob')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(APK)
    expect(res.headers).toMatchObject({
      'accept-ranges': 'bytes',
      'cache-control': 'no-cache',
      'content-disposition': 'attachment; filename="aurboda.apk"',
      'content-length': String(APK.length),
      'content-type': 'application/vnd.android.package-archive',
    })
  })

  test('answers a range request with that part', async () => {
    const res = await request(carried).get(URL_PATH).set('Range', 'bytes=3-5').responseType('blob')
    expect(res.status).toBe(206)
    expect(res.headers['content-range']).toBe(`bytes 3-5/${APK.length}`)
    expect(res.body).toEqual(APK.subarray(3, 6))
  })

  test('answers 304 to a copy that is still current', async () => {
    const { headers } = await request(carried).get(URL_PATH)
    const res = await request(carried).get(URL_PATH).set('If-None-Match', headers.etag!)
    expect(res.status).toBe(304)
  })

  test('answers 404 when the server carries none', async () => {
    const res = await request(null).get(URL_PATH)
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'This server carries no Android app', success: false })
  })
})
