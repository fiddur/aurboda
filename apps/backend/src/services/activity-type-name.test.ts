import { describe, expect, test } from 'vitest'

import { activityTypeKey, legacyActivityTypeKey } from './activity-type-name.ts'

const hashed = /^type_[0-9a-f]{10}$/
const validKey = /^[a-z][a-z0-9_]*$/

describe('legacyActivityTypeKey', () => {
  test.each([
    ['Morning Walk', 'morning_walk'],
    ['5k run', 't_5k_run'],
    ['!!!', 'unknown'],
    ['Löpning', 'l_pning'],
    ['Yoga (hot)', 'yoga_hot'],
  ])('%s gives %s', (name, key) => {
    expect(legacyActivityTypeKey(name)).toBe(key)
  })
})

describe('activityTypeKey', () => {
  test.each([
    ['Löpning', 'lopning'],
    ['Smørrebrød', 'smorrebrod'],
    ['Straße', 'strasse'],
    ['Morning Walk', 'morning_walk'],
    ['5k run', 't_5k_run'],
  ])('%s gives %s', (name, key) => {
    expect(activityTypeKey(name)).toBe(key)
  })

  test('a name with nothing ASCII left gets a hashed key, one per name', () => {
    expect(activityTypeKey('日本語')).toMatch(hashed)
    expect(activityTypeKey('!!!')).toMatch(hashed)
    expect(activityTypeKey('日本語')).not.toBe(activityTypeKey('!!!'))
    expect(activityTypeKey('中文')).not.toBe(activityTypeKey('日本語'))
  })

  test('the hashed key is stable across calls, surrounding space and normalisation form', () => {
    const key = activityTypeKey('日本語')
    expect(activityTypeKey('日本語')).toBe(key)
    expect(activityTypeKey('  日本語 ')).toBe(key)
    expect(activityTypeKey('日本語'.normalize('NFD'))).toBe(key)
  })

  test.each([[''], ['   '], ['\t\n']])('a blank name %j gives unknown, not a hash', (name) => {
    expect(activityTypeKey(name)).toBe('unknown')
  })

  test('every key is a valid type name', () => {
    for (const name of ['Löpning', 'Smørrebrød', 'Straße', '5k run', '日本語', '!!!', '中文', 'Yoga (hot)']) {
      expect(activityTypeKey(name)).toMatch(validKey)
      expect(legacyActivityTypeKey(name)).toMatch(validKey)
    }
  })
})
