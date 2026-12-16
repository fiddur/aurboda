import { describe, expect, test } from 'vitest'

import { garminHrZoneThresholds } from './hr-zones.ts'

const floors = (one: number, two: number, three: number, four: number, five: number) => ({
  zone1Floor: one,
  zone2Floor: two,
  zone3Floor: three,
  zone4Floor: four,
  zone5Floor: five,
})

const defaultZones = { sport: 'DEFAULT', trainingMethod: 'HR_MAX', ...floors(98, 117, 137, 156, 176) }

describe('garminHrZoneThresholds', () => {
  test('reads the DEFAULT sport among several', () => {
    const answer = [
      { sport: 'RUNNING', trainingMethod: 'HR_MAX', ...floors(100, 120, 140, 160, 180) },
      defaultZones,
      { sport: 'CYCLING', trainingMethod: 'HR_MAX', ...floors(95, 115, 135, 150, 170) },
    ]
    expect(garminHrZoneThresholds(answer)).toEqual({ 1: 98, 2: 117, 3: 137, 4: 156, 5: 176 })
  })

  test('the sport is matched without regard to case', () => {
    expect(garminHrZoneThresholds([{ ...defaultZones, sport: 'default' }])).toEqual({
      1: 98,
      2: 117,
      3: 137,
      4: 156,
      5: 176,
    })
  })

  test('without DEFAULT, an entry without a sport, else the first with every floor', () => {
    expect(
      garminHrZoneThresholds([
        { sport: 'RUNNING', ...floors(100, 120, 140, 160, 180) },
        floors(90, 110, 130, 150, 170),
      ]),
    ).toEqual({ 1: 90, 2: 110, 3: 130, 4: 150, 5: 170 })
    expect(
      garminHrZoneThresholds([
        { sport: 'RUNNING', zone1Floor: 100 },
        { sport: 'CYCLING', ...floors(95, 115, 135, 150, 170) },
      ]),
    ).toEqual({ 1: 95, 2: 115, 3: 135, 4: 150, 5: 170 })
  })

  test('rounds the floors', () => {
    expect(garminHrZoneThresholds([{ sport: 'DEFAULT', ...floors(97.6, 117.2, 137, 156.5, 176) }])).toEqual({
      1: 98,
      2: 117,
      3: 137,
      4: 157,
      5: 176,
    })
  })

  test('reads the object form and an entries wrapper', () => {
    const zones = { 1: 98, 2: 117, 3: 137, 4: 156, 5: 176 }
    expect(garminHrZoneThresholds(defaultZones)).toEqual(zones)
    expect(garminHrZoneThresholds({ entries: [defaultZones] })).toEqual(zones)
  })

  test('missing floors give none', () => {
    expect(
      garminHrZoneThresholds([
        { sport: 'DEFAULT', trainingMethod: 'HR_MAX', zone1Floor: 100, zone2Floor: 120 },
      ]),
    ).toBeNull()
    expect(garminHrZoneThresholds([{ ...defaultZones, zone5Floor: '176' }])).toBeNull()
  })

  test('floors that do not ascend give none', () => {
    expect(garminHrZoneThresholds([{ sport: 'DEFAULT', ...floors(120, 117, 137, 156, 176) }])).toBeNull()
  })

  test('floors outside 40 to 220 bpm give none', () => {
    expect(garminHrZoneThresholds([{ sport: 'DEFAULT', ...floors(30, 117, 137, 156, 176) }])).toBeNull()
    expect(garminHrZoneThresholds([{ sport: 'DEFAULT', ...floors(98, 117, 137, 156, 240) }])).toBeNull()
  })

  test('an empty or unreadable answer gives none', () => {
    expect(garminHrZoneThresholds([])).toBeNull()
    expect(garminHrZoneThresholds({})).toBeNull()
    expect(garminHrZoneThresholds(null)).toBeNull()
    expect(garminHrZoneThresholds('zones')).toBeNull()
  })
})
