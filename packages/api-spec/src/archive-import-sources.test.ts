import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  archiveImportSources,
  archiveImportSourceInfo,
  archiveItemRank,
  archivePartBasePath,
  archivePartNumber,
  classifyArchivePath,
  isSplitCsvPath,
  isSplitJsonPath,
  isSplitXmlPath,
  paddedPartPath,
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

describe('classifyArchivePath (google)', () => {
  const google = archiveImportSourceInfo('google')
  const health = 'Google Health/Physical Activity_GoogleData'
  const fit = 'Fit/All Data'

  it('reads the sleep and exercise CSVs of Google Health as the index', () => {
    for (const name of [
      'UserSleeps_2024-01-01.csv',
      'UserSleepStages_2024-01-01.csv',
      'UserSleepScores_2024-01-01.csv',
      'UserExercises_2024-01-01.csv',
    ]) {
      for (const prefix of ['Takeout/', '']) {
        const path = `${prefix}Google Health/Health Fitness Data_GoogleData/${name}`
        assert.equal(classifyArchivePath(google, path), 'index', path)
      }
    }
  })

  it('reads the Google Health activity CSVs and the Fit sessions and data streams as items', () => {
    for (const path of [
      `${health}/Heart Rate/heart_rate_2024-01-01.csv`,
      `${health}/Steps/steps_2024-01-01.csv`,
      `${health}/Distance/distance_2024-01-01.csv`,
      `${health}/Floors/floors_2024-01-01.csv`,
      `${health}/Gps Location/gps_location_2024-01-01.csv`,
      `${health}/Daily Resting Heart Rate/daily_resting_heart_rate.csv`,
      `${health}/Heart Rate Variability/heart_rate_variability_2024-01-01.csv`,
      `${health}/Daily Respiratory Rate/daily_respiratory_rate.csv`,
      `${health}/Weight/weight.csv`,
      'Fit/All Sessions/2018-01-17T08_48_33+01_00_RUNNING.json',
      `${fit}/raw_com.google.heart_rate.bpm_fi.polar.polarflow_.json`,
      `${fit}/raw_com.google.location.sample_com.strava_.json`,
      `${fit}/derived_com.google.location.sample_com.google.android.apps.fitness_app_location.json`,
      `${fit}/derived_com.google.step_count.delta_com.google.android.gms_merge_step_deltas.json`,
      `${fit}/derived_com.google.distance.delta_com.google.android.gms_merge_distance_delta.json`,
      `${fit}/raw_com.google.weight_com.google.android.apps.fitness_user_input.json`,
    ]) {
      assert.equal(classifyArchivePath(google, `Takeout/${path}`), 'item', path)
      assert.equal(classifyArchivePath(google, path), 'item', path)
    }
  })

  it('classifies a part of a Fit data stream as the stream, and knows the streams may be split', () => {
    const path = `Takeout/${fit}/raw_com.google.heart_rate.bpm_fi.polar.polarflow_.json`
    assert.equal(classifyArchivePath(google, `${path}#3`), 'item')
    assert.equal(isSplitJsonPath(google, `${path}#3`), true)
    assert.equal(isSplitJsonPath(google, 'Takeout/Fit/All Sessions/a_RUNNING.json'), false)
    assert.equal(isSplitJsonPath(google, `Takeout/${health}/Heart Rate/heart_rate_2024-01-01.csv`), false)
  })

  it('sends Google Health before Google Fit', () => {
    assert.ok(
      archiveItemRank(google, `${health}/Weight/weight.csv`) <
        archiveItemRank(google, 'Fit/All Sessions/a_RUNNING.json'),
    )
  })

  it('ignores what is not imported', () => {
    for (const path of [
      `Takeout/${health}/Calories/calories_2024-01-01.csv`,
      `Takeout/${health}/Time In Heart Rate Zone/time_in_heart_rate_zone_2024-01-01.csv`,
      `Takeout/${health}/Daily Heart Rate Variability/daily_heart_rate_variability.csv`,
      `Takeout/${health}/Heart Rate/README.txt`,
      'Takeout/Google Health/Health Fitness Data_GoogleData/README.txt',
      `Takeout/${fit}/derived_com.google.calories.expended_com.google.android.gms_merged.json`,
      `Takeout/${fit}/raw_com.google.step_count.delta_com.google.android.gms_raw.json`,
      'Takeout/Fit/Activities/2018-01-17T08_48_33+01_00_RUNNING.tcx',
      'Takeout/Fit/Daily activity metrics/2018-01-17.csv',
      'Takeout/Mail/All mail.mbox',
    ]) {
      assert.equal(classifyArchivePath(google, path), null, path)
    }
  })
})

describe('classifyArchivePath (polar)', () => {
  const polar = archiveImportSourceInfo('polar')
  const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e'

  it('reads the sleep results as the index', () => {
    for (const path of [`sleep_result_1234-${uuid}.json`, `polar-export/sleep_result_1234-${uuid}.json`]) {
      assert.equal(classifyArchivePath(polar, path), 'index', path)
    }
  })

  it('reads training sessions, daily activity, calendar items and fitness tests as items, in that order', () => {
    const items = [
      `training-session_2021-05-04T07-30-00_987654321-${uuid}.json`,
      `activity-2021-05-04-${uuid}.json`,
      `calendar-items-1234-${uuid}.json`,
      `fitness-test-results-1234-2021-05-04-07-30-00-000-${uuid}.json`,
    ]
    for (const path of items) {
      assert.equal(classifyArchivePath(polar, path), 'item', path)
      assert.equal(classifyArchivePath(polar, `folder/${path}`), 'item', path)
    }
    assert.deepEqual(
      items.map((path) => archiveItemRank(polar, path)),
      [0, 1, 2, 3],
    )
  })

  it('ignores everything else', () => {
    for (const path of [
      `training-target-2021-05-04-123-${uuid}.json`,
      `sport_profiles_1234-${uuid}.json`,
      `products-devices-1234-${uuid}.json`,
      `planned-route-1234-5678-${uuid}.json`,
      `favourite-targets-1234-${uuid}.json`,
      `account-data-1234-${uuid}.json`,
      `account-profile-1234-${uuid}.json`,
      `profile-picture-1234-SMALL-${uuid}.png`,
      `profile-picture-1234-LARGE-${uuid}.png`,
    ]) {
      assert.equal(classifyArchivePath(polar, path), null, path)
    }
  })
})

describe('classifyArchivePath (withings)', () => {
  const withings = archiveImportSourceInfo('withings')

  it('has no index, and reads the measurement, sleep, daily total and heart rate files as items', () => {
    assert.deepEqual(withings.index_paths, [])
    for (const path of [
      'weight.csv',
      'bp.csv',
      'body_temperature.csv',
      'temperature.csv',
      'spo2.csv',
      'raw_tracker_spo2-auto.csv',
      'sleep.csv',
      'aggregates_steps.csv',
      'aggregates_distance.csv',
      'raw_hr_hr.csv',
      'raw_bed_hr.csv',
    ]) {
      assert.equal(classifyArchivePath(withings, path), 'item', path)
      assert.equal(classifyArchivePath(withings, `data_FRE_1234/${path.toUpperCase()}`), 'item', path)
    }
  })

  it('ignores everything else', () => {
    for (const path of [
      'activities.csv',
      'height.csv',
      'signal.csv',
      'aggregates_calories_earned.csv',
      'aggregates_elevation.csv',
      'raw_tracker_steps.csv',
      'raw_tracker_distance.csv',
      'raw_hr_rr.csv',
      'raw_tracker_temperature.csv',
      'sleep_states.csv',
      'weight.json',
    ]) {
      assert.equal(classifyArchivePath(withings, path), null, path)
    }
  })
})

describe('classifyArchivePath (zero)', () => {
  const zero = archiveImportSourceInfo('zero')

  it('is the one source whose ZIP may be encrypted', () => {
    assert.deepEqual(
      archiveImportSources.filter((source) => source.zip_password).map((source) => source.id),
      ['zero'],
    )
  })

  it('has no index, and reads firestore.json wherever it is', () => {
    assert.deepEqual(zero.index_paths, [])
    for (const path of [
      'firestore.json',
      'data/zero-fasting-data_0000/firestore.json',
      'zero/data/zero-fasting-data_0000/FIRESTORE.JSON',
    ]) {
      assert.equal(classifyArchivePath(zero, path), 'item', path)
    }
  })

  it('ignores the other files and what macOS adds', () => {
    for (const path of [
      'data/zero-fasting-data_0000/biodata.json',
      'data/zero-fasting-data_0000/amplitude.json',
      'data/zero-fasting-data_0000/zero-api.json',
      'data/zero-fasting-data_0000/my-firestore.json',
      '__MACOSX/data/zero-fasting-data_0000/firestore.json',
      'data/zero-fasting-data_0000/._firestore.json',
    ]) {
      assert.equal(classifyArchivePath(zero, path), null, path)
    }
  })
})

describe('classifyArchivePath (apple health)', () => {
  const apple = archiveImportSourceInfo('apple_health')

  it('has no index, and reads export.xml (in any language) and the workout routes as items, in that order', () => {
    assert.deepEqual(apple.index_paths, [])
    const xml = ['apple_health_export/export.xml', 'apple_health_export/eksport.xml', 'export.xml']
    const routes = [
      'apple_health_export/workout-routes/route_2024-05-01_7.12am.gpx',
      'workout-routes/route_2024-05-01_7.12am.GPX',
    ]
    for (const path of [...xml, ...routes]) assert.equal(classifyArchivePath(apple, path), 'item', path)
    for (const path of xml) assert.equal(archiveItemRank(apple, path), 0, path)
    for (const path of routes) assert.equal(archiveItemRank(apple, path), 1, path)
  })

  it('sends export.xml in parts, each classified as the file', () => {
    const part = paddedPartPath('apple_health_export/export.xml', 7)
    assert.equal(part, 'apple_health_export/export.xml#00007')
    assert.equal(archivePartBasePath(part), 'apple_health_export/export.xml')
    assert.equal(archivePartNumber(part), 7)
    assert.equal(classifyArchivePath(apple, part), 'item')
    assert.equal(isSplitXmlPath(apple, part), true)
    assert.equal(isSplitXmlPath(apple, 'apple_health_export/workout-routes/route_1.gpx'), false)
    assert.equal(isSplitJsonPath(apple, part), false)
  })

  it('ignores the clinical document, electrocardiograms and anything deeper', () => {
    for (const path of [
      'apple_health_export/export_cda.xml',
      'apple_health_export/electrocardiograms/ecg_2024-05-01.csv',
      'apple_health_export/clinical-records/a.json',
      'a/b/export.xml',
      'apple_health_export/workout-routes/route_1.gpx.txt',
    ]) {
      assert.equal(classifyArchivePath(apple, path), null, path)
    }
  })
})

describe('classifyArchivePath (oura)', () => {
  const oura = archiveImportSourceInfo('oura')
  const nested = (path: string) => oura.nested_zip_paths.some((p) => new RegExp(p, 'i').test(path))

  it('takes loose files or a ZIP, and has no index', () => {
    assert.equal(oura.loose_files, true)
    assert.deepEqual(oura.index_paths, [])
    assert.ok(nested('oura-export.zip'))
    assert.ok(!nested('oura-export.zip/__MACOSX/inner.zip'))
  })

  it('reads every JSON and CSV file as an item, and may split the JSON files', () => {
    for (const path of [
      'dailysleep.csv',
      'oura-export.zip/sleepmodel.CSV',
      'oura-export.zip/data/daily_readiness.json',
      'heartrate.json#2',
    ]) {
      assert.equal(classifyArchivePath(oura, path), 'item', path)
    }
    assert.equal(isSplitJsonPath(oura, 'oura-export.zip/sleep.json'), true)
    assert.equal(isSplitJsonPath(oura, 'oura-export.zip/sleepmodel.csv'), false)
  })

  it('leaves out other files and what macOS adds to a ZIP', () => {
    for (const path of [
      'readme.txt',
      'photo.png',
      'oura-export.zip/__MACOSX/dailysleep.csv',
      '._sleep.json',
    ]) {
      assert.equal(classifyArchivePath(oura, path), null, path)
    }
  })
})

describe('classifyArchivePath (activity files)', () => {
  const files = archiveImportSourceInfo('activity_files')
  const nested = (path: string) => files.nested_zip_paths.some((p) => new RegExp(p, 'i').test(path))

  it('takes loose files and has no index', () => {
    assert.equal(files.loose_files, true)
    assert.deepEqual(files.index_paths, [])
  })

  it('reads FIT, GPX and TCX files anywhere, gzipped or not, as items', () => {
    for (const path of [
      'Morning_Ride.fit',
      'ride.FIT.gz',
      'rides.zip/2024/a.gpx',
      'b.tcx.gz',
      'export.zip/inner.zip/c.TCX',
    ]) {
      assert.equal(classifyArchivePath(files, path), 'item', path)
    }
  })

  it('opens ZIPs, and leaves out other files and what macOS adds to a ZIP', () => {
    assert.ok(nested('rides.zip'))
    assert.ok(nested('rides.zip/more.ZIP'))
    assert.ok(!nested('rides.zip/__MACOSX/more.zip'))
    for (const path of [
      'notes.txt',
      'ride.fit.zip.txt',
      'photo.jpg',
      'rides.zip/__MACOSX/a.fit',
      'rides.zip/__MACOSX/sub/._a.fit',
      'rides.zip/._a.fit',
      '._a.gpx',
    ]) {
      assert.equal(classifyArchivePath(files, path), null, path)
    }
  })
})

describe('classifyArchivePath (last.fm)', () => {
  const lastfm = archiveImportSourceInfo('lastfm')
  const nested = (path: string) => lastfm.nested_zip_paths.some((p) => new RegExp(p, 'i').test(path))

  it('takes loose files or a ZIP, and has no index', () => {
    assert.equal(lastfm.loose_files, true)
    assert.deepEqual(lastfm.index_paths, [])
    assert.ok(nested('scrobbles.zip'))
    assert.ok(!nested('scrobbles.zip/__MACOSX/inner.zip'))
  })

  it('reads every CSV file as an item, and may split it into parts', () => {
    for (const path of ['scrobbles-someone-1765807200.csv', 'export.zip/scrobbles-someone-1.CSV']) {
      assert.equal(classifyArchivePath(lastfm, path), 'item', path)
      assert.equal(isSplitCsvPath(lastfm, path), true, path)
    }
    const part = paddedPartPath('scrobbles-someone-1765807200.csv', 12)
    assert.equal(part, 'scrobbles-someone-1765807200.csv#00012')
    assert.equal(archivePartBasePath(part), 'scrobbles-someone-1765807200.csv')
    assert.equal(archivePartNumber(part), 12)
    assert.equal(classifyArchivePath(lastfm, part), 'item')
    assert.equal(isSplitCsvPath(lastfm, part), true)
    assert.equal(isSplitJsonPath(lastfm, part), false)
    assert.equal(isSplitXmlPath(lastfm, part), false)
  })

  it('leaves out other files and what macOS adds to a ZIP', () => {
    for (const path of [
      'scrobbles.json',
      'scrobbles.xml',
      'export.zip/__MACOSX/scrobbles.csv',
      '._scrobbles.csv',
    ]) {
      assert.equal(classifyArchivePath(lastfm, path), null, path)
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
    assert.equal(isSplitXmlPath(garmin, 'DI-Connect-Aggregator/UDSFile_1.json'), false)
  })
})
