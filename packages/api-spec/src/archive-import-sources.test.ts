import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  archiveImportSourceInfo,
  archiveItemRank,
  archivePartBasePath,
  archivePartNumber,
  classifyArchivePath,
  isSplitJsonPath,
} from './archive-import-sources.ts'

describe('classifyArchivePath (strava)', () => {
  const strava = archiveImportSourceInfo('strava')

  it('reads activities.csv at the root or in one leading folder as the index', () => {
    assert.equal(classifyArchivePath(strava, 'activities.csv'), 'index')
    assert.equal(classifyArchivePath(strava, 'export_123/activities.csv'), 'index')
    assert.equal(classifyArchivePath(strava, 'Activities.CSV'), 'index')
    assert.equal(classifyArchivePath(strava, 'a/b/activities.csv'), null)
  })

  it('reads FIT, GPX, TCX and BIN files under activities/, gzipped or not, as items', () => {
    for (const path of [
      'activities/3517781504.fit.gz',
      'activities/1.gpx',
      'activities/2.tcx.gz',
      'activities/10765422213.bin.gz',
      'export_1/activities/9.FIT',
    ]) {
      assert.equal(classifyArchivePath(strava, path), 'item', path)
    }
  })

  it('ignores everything else', () => {
    for (const path of ['media/1.jpg', 'routes/1.gpx', 'profile.csv', 'activities/1.jpg', 'activities/']) {
      assert.equal(classifyArchivePath(strava, path), null, path)
    }
  })
})

describe('classifyArchivePath (garmin)', () => {
  const garmin = archiveImportSourceInfo('garmin')
  const nested = (path: string) => garmin.nested_zip_paths.some((p) => new RegExp(p, 'i').test(path))

  it('reads the summarized activities, with or without a leading folder, as the index', () => {
    for (const path of [
      'DI_CONNECT/DI-Connect-Fitness/someone@example.com_0_summarizedActivities.json',
      'DI-Connect-Fitness/someone_1_summarizedActivities.json',
      'di_connect/di-connect-fitness/X_0_SUMMARIZEDACTIVITIES.JSON',
    ]) {
      assert.equal(classifyArchivePath(garmin, path), 'index', path)
    }
  })

  it('reads activity files inside the uploaded-files ZIPs, sleep and daily summaries as items', () => {
    for (const path of [
      'DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip/someone_12345678901.fit',
      'DI-Connect-Uploaded-Files/UploadedFiles_0-_Part2.zip/sub/2019-03-03.tcx',
      'DI-Connect-Uploaded-Files/UploadedFiles_0-_Part2.zip/a.GPX',
      'DI_CONNECT/DI-Connect-Wellness/2024-01-01_2024-04-10_123_sleepData.json',
      'DI_CONNECT/DI-Connect-Aggregator/UDSFile_2024-01-01_2024-04-10.json',
    ]) {
      assert.equal(classifyArchivePath(garmin, path), 'item', path)
    }
  })

  it('opens the uploaded-files ZIPs, and ignores everything else', () => {
    assert.ok(nested('DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip'))
    assert.ok(!nested('DI_CONNECT/DI-Connect-Fitness/x.zip'))
    for (const path of [
      'DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip',
      'DI_CONNECT/DI-Connect-Uploaded-Files/a.fit',
      'DI_CONNECT/DI-Connect-Fitness/someone_personalRecord.json',
      'DI_CONNECT/DI-Connect-Wellness/123_userBioMetrics.json',
      'DI_CONNECT/DI-Connect-Aggregator/HydrationLogFile_2024.json',
    ]) {
      assert.equal(classifyArchivePath(garmin, path), null, path)
    }
  })
})

describe('parts and ordering', () => {
  const garmin = archiveImportSourceInfo('garmin')

  it('classifies a part <path>#<k> as the file it was cut from', () => {
    const path = 'DI_CONNECT/DI-Connect-Wellness/a_sleepData.json'
    assert.equal(archivePartBasePath(`${path}#3`), path)
    assert.equal(archivePartNumber(`${path}#3`), 3)
    assert.equal(archivePartNumber(path), null)
    assert.equal(classifyArchivePath(garmin, `${path}#12`), 'item')
  })

  it('ranks an item by the first item pattern it matches', () => {
    assert.equal(archiveItemRank(garmin, 'DI-Connect-Uploaded-Files/x.zip/a.fit'), 0)
    assert.equal(archiveItemRank(garmin, 'DI-Connect-Aggregator/UDSFile_1.json#2'), 2)
    assert.equal(archiveItemRank(garmin, 'nothing.txt'), garmin.item_paths.length)
  })

  it('knows which files may be split', () => {
    assert.equal(isSplitJsonPath(garmin, 'DI-Connect-Aggregator/UDSFile_1.json'), false)
  })
})
