import { describe, expect, it } from 'vitest'

import { formatWeight, kgToUnit, unitLabel, unitToKg, weightInUnit } from './weightUnit'

describe('kgToUnit and unitToKg', () => {
  it('leave kg as it is', () => {
    expect(kgToUnit(81.25, 'kg')).toBe(81.25)
    expect(unitToKg(81.25, 'kg')).toBe(81.25)
  })

  it('convert lb at 0.45359237 kg, storing kg at 4 decimals', () => {
    expect(kgToUnit(0.45359237, 'lb')).toBe(1)
    expect(unitToKg(180, 'lb')).toBe(81.6466)
    expect(unitToKg(45, 'lb')).toBe(20.4117)
  })

  it('give back the typed lb once shown at 1 decimal', () => {
    for (const lb of [1, 2.5, 45, 135, 180, 225, 315, 405.5]) {
      expect(weightInUnit(unitToKg(lb, 'lb'), 'lb')).toBe(lb)
    }
  })
})

describe('weightInUnit', () => {
  it('rounds lb to 1 decimal and kg to 2', () => {
    expect(weightInUnit(80, 'lb')).toBe(176.4)
    expect(weightInUnit(81.6466, 'kg')).toBe(81.65)
    expect(weightInUnit(1.25, 'kg')).toBe(1.25)
  })
})

describe('formatWeight', () => {
  it('shows the weight in the unit at 1 decimal, without a trailing .0', () => {
    expect(formatWeight(80, 'kg')).toBe('80 kg')
    expect(formatWeight(80, 'lb')).toBe('176.4 lb')
    expect(formatWeight(81.6466, 'lb')).toBe('180 lb')
    expect(formatWeight(12.25)).toBe('12.3 kg')
  })
})

describe('unitLabel', () => {
  it('is the unit', () => {
    expect(unitLabel('kg')).toBe('kg')
    expect(unitLabel('lb')).toBe('lb')
  })
})
