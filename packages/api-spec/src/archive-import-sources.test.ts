import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { archiveImportSourceInfo, classifyArchivePath } from './archive-import-sources.ts'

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
