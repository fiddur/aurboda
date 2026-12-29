import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { contextualHrvMetrics, hrZoneMetrics, validMetrics } from './common.ts'
import { metricCatalogGroups } from './metric-catalog.ts'
import {
  isSyncedDayCount,
  measurementOwnerOf,
  metricDerivedFrom,
  metricListGroups,
  metricNameFrom,
  metricTitle,
  namedMetricListGroups,
} from './metric-list.ts'

const catalog = [{ display_name: 'LDL cholesterol', name: 'ldl_cholesterol' }]

describe('metricListGroups', () => {
  it('hold every catalogue group once, and only those are without a name', () => {
    const keys = metricListGroups.map((group) => group.key)
    assert.equal(new Set(keys).size, keys.length)
    assert.deepEqual(
      metricListGroups
        .filter((group) => !('name' in group))
        .map((group) => group.key)
        .toSorted(),
      metricCatalogGroups.toSorted(),
    )
  })

  it('take the names of the catalogue groups from the catalogue', () => {
    const groups = namedMetricListGroups([{ key: 'lipids', name: 'Blood fats' }])
    assert.equal(groups.find((group) => group.key === 'lipids')?.name, 'Blood fats')
    assert.equal(groups[0]?.name, 'Your own')
    assert.equal(groups.at(-1)?.key, 'no_definition')
  })
})

describe('metricDerivedFrom', () => {
  it('names the metric a derived one is read from', () => {
    for (const metric of contextualHrvMetrics) assert.equal(metricDerivedFrom(metric), 'hrv_rmssd')
    for (const metric of hrZoneMetrics) assert.equal(metricDerivedFrom(metric), 'heart_rate')
  })

  it('is undefined for a metric with measurements of its own', () => {
    assert.equal(metricDerivedFrom('hrv_rmssd'), undefined)
    assert.equal(metricDerivedFrom('mood'), undefined)
  })
})

describe('metricTitle', () => {
  it('takes the label of a built-in metric, the catalogue name, or the identifier as words', () => {
    assert.equal(metricTitle('hrv_rmssd'), 'HRV (RMSSD)')
    assert.equal(metricTitle('bone_mass'), 'Bone Mass')
    assert.equal(metricTitle('ldl_cholesterol', catalog), 'LDL cholesterol')
    assert.equal(metricTitle('morning_mood', catalog), 'Morning Mood')
  })

  it('takes the description of a custom metric when it is its name written out', () => {
    const custom = [
      { description: 'Kaffe på morgonen', name: 'kaffe_pa_morgonen' },
      { description: 'How I feel', name: 'mood' },
      { description: 'ldl-Cholesterol', name: 'ldl_cholesterol' },
    ]
    assert.equal(metricTitle('kaffe_pa_morgonen', catalog, custom), 'Kaffe på morgonen')
    assert.equal(metricTitle('mood', catalog, custom), 'Mood')
    assert.equal(metricTitle('ldl_cholesterol', catalog, custom), 'LDL cholesterol')
  })

  it('does not give a custom metric the label of a dashboard value of the same name', () => {
    assert.equal(metricTitle('hrv_7day'), 'Hrv 7day')
  })

  it('has no abbreviation in lower case for a built-in metric', () => {
    for (const metric of validMetrics) {
      assert.doesNotMatch(metricTitle(metric), /\b(Hrv|Rem|Hr|Vo2|Spo2|Ffmi)\b/)
    }
  })
})

describe('metricNameFrom', () => {
  it('makes an identifier of a name, without accents and signs', () => {
    assert.equal(metricNameFrom(' Längd på hopp (cm) '), 'langd_pa_hopp_cm')
  })
})

describe('measurementOwnerOf', () => {
  it('says where a value of another record is changed', () => {
    assert.deepEqual(measurementOwnerOf('lab_report'), { label: 'a lab report', path: '/reports' })
    assert.equal(measurementOwnerOf('oura'), undefined)
    assert.equal(measurementOwnerOf('constructor'), undefined)
  })
})

describe('isSyncedDayCount', () => {
  it('holds for what is synced of a metric counted per day', () => {
    assert.equal(isSyncedDayCount('steps', 'polar'), true)
    assert.equal(isSyncedDayCount('floors_climbed', 'health_connect_aggregate'), true)
    assert.equal(isSyncedDayCount('steps', 'aurboda'), false)
    assert.equal(isSyncedDayCount('calories_active', 'garmin'), false)
    assert.equal(isSyncedDayCount('weight', 'withings'), false)
  })
})
