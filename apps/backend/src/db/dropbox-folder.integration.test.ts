import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  clearDropboxCursor,
  getDropboxFolder,
  setDropboxAccountEmail,
  setDropboxCursor,
  setDropboxFolderPath,
} from './dropbox-folder.ts'

const CONTAINER_TIMEOUT = 120_000

describe('Dropbox folder integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('answers the Wahoo folder and no cursor before anything is stored', async () => {
    expect(await getDropboxFolder(getTestUser())).toEqual({
      account_email: null,
      cursor: null,
      folder_path: '/Apps/WahooFitness',
    })
  })

  test('stores a cursor for the default folder without a row', async () => {
    const user = getTestUser()
    expect(await setDropboxCursor(user, '/Apps/WahooFitness', 'c1')).toBe(true)
    expect(await getDropboxFolder(user)).toEqual({
      account_email: null,
      cursor: 'c1',
      folder_path: '/Apps/WahooFitness',
    })
  })

  test('changing the folder drops the cursor, setting the same folder keeps it', async () => {
    const user = getTestUser()
    await setDropboxCursor(user, '/Apps/WahooFitness', 'c1')
    await setDropboxFolderPath(user, '/Apps/WahooFitness')
    expect((await getDropboxFolder(user)).cursor).toBe('c1')

    await setDropboxFolderPath(user, '/Rides')
    expect(await getDropboxFolder(user)).toEqual({ account_email: null, cursor: null, folder_path: '/Rides' })
  })

  test('a cursor of a folder that was changed meanwhile is not stored', async () => {
    const user = getTestUser()
    await setDropboxFolderPath(user, '/Rides')
    expect(await setDropboxCursor(user, '/Apps/WahooFitness', 'stale')).toBe(false)
    expect(await getDropboxFolder(user)).toEqual({ account_email: null, cursor: null, folder_path: '/Rides' })
  })

  test('clearDropboxCursor keeps the folder', async () => {
    const user = getTestUser()
    await setDropboxFolderPath(user, '/Rides')
    await setDropboxCursor(user, '/Rides', 'c2')
    await clearDropboxCursor(user)
    expect(await getDropboxFolder(user)).toEqual({ account_email: null, cursor: null, folder_path: '/Rides' })
  })

  test('keeps the account email beside the folder and cursor', async () => {
    const user = getTestUser()
    await setDropboxAccountEmail(user, 'a@example.org')
    expect(await getDropboxFolder(user)).toEqual({
      account_email: 'a@example.org',
      cursor: null,
      folder_path: '/Apps/WahooFitness',
    })
    await setDropboxFolderPath(user, '/Rides')
    await setDropboxCursor(user, '/Rides', 'c3')
    expect((await getDropboxFolder(user)).account_email).toBe('a@example.org')
    await setDropboxAccountEmail(user, null)
    expect((await getDropboxFolder(user)).account_email).toBeNull()
  })
})
