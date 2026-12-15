import { describe, expect, test } from 'vitest'

import { type ItemIconIndex, rekeyItemIcons, renamedActivityIcons } from './item-icons.ts'

const WORK = '11111111-1111-4111-8111-111111111111'
const PROGRAMMING = '22222222-2222-4222-8222-222222222222'

const index: ItemIconIndex = {
  categories: [
    { id: WORK, name: ['Work'] },
    { id: PROGRAMMING, name: ['Work', 'Programming'] },
  ],
  types: [
    { aliases: ['coffee'], display_name: 'Coffee', name: 'coffee' },
    { aliases: ['evening walk'], display_name: 'Evening Walk', name: 'evening_stroll' },
    { aliases: [], display_name: 'Löpning', name: 'l_pning' },
    { aliases: [], display_name: 'Deep Meditation', name: 'meditation' },
  ],
}

const keep = { dropUnmatched: false }
const drop = { dropUnmatched: true }

describe('rekeyItemIcons', () => {
  test('a plain type name moves to its activity key', () => {
    expect(rekeyItemIcons({ meditation: '🧘' }, index, keep)).toEqual({
      dropped: 0,
      icons: { 'activity:meditation': '🧘' },
      rekeyed: 1,
    })
  })

  test('a plain display name resolves by alias', () => {
    expect(rekeyItemIcons({ 'Evening Walk': '🚶' }, index, keep).icons).toEqual({
      'activity:evening_stroll': '🚶',
    })
  })

  test('a display name resolves to the legacy key of a type created before #2366', () => {
    expect(rekeyItemIcons({ Löpning: '🏃' }, index, keep).icons).toEqual({ 'activity:l_pning': '🏃' })
  })

  test('a display name with no alias resolves by display name, case-insensitively', () => {
    expect(rekeyItemIcons({ 'deep meditation': '🧘' }, index, keep).icons).toEqual({
      'activity:meditation': '🧘',
    })
  })

  test('a category path moves to the category id, exact or case-insensitive', () => {
    expect(
      rekeyItemIcons({ 'category:Work': '💼', 'category:work > programming': '💻' }, index, keep),
    ).toEqual({
      dropped: 0,
      icons: { [`category:${PROGRAMMING}`]: '💻', [`category:${WORK}`]: '💼' },
      rekeyed: 2,
    })
  })

  test('id keys and fixed vocabularies are kept as they are', () => {
    const icons = {
      'activity:coffee': '☕',
      [`category:${WORK}`]: '💼',
      'category:33333333-3333-4333-8333-333333333333': '🗑️',
      'exercise:Running': '🏃',
      'meal:lunch': '🥗',
      'other:thing': '✨',
    }
    expect(rekeyItemIcons(icons, index, drop)).toEqual({ dropped: 0, icons, rekeyed: 0 })
  })

  test('a name key that names no item is dropped and counted, or kept', () => {
    const icons = { 'category:Gone': '❓', Nowhere: '❓', coffee: '☕' }
    expect(rekeyItemIcons(icons, index, drop)).toEqual({
      dropped: 2,
      icons: { 'activity:coffee': '☕' },
      rekeyed: 1,
    })
    expect(rekeyItemIcons(icons, index, keep)).toEqual({
      dropped: 0,
      icons: { 'activity:coffee': '☕', 'category:Gone': '❓', Nowhere: '❓' },
      rekeyed: 1,
    })
  })

  test('an id key already present wins over a name key for the same item, and the first name key wins', () => {
    expect(rekeyItemIcons({ Coffee: '🍵', 'activity:coffee': '☕' }, index, keep)).toEqual({
      dropped: 0,
      icons: { 'activity:coffee': '☕' },
      rekeyed: 1,
    })
    expect(rekeyItemIcons({ Coffee: '🍵', coffee: '☕' }, index, keep).icons).toEqual({
      'activity:coffee': '🍵',
    })
  })

  test('an empty string, an explicit clear, is carried as it is', () => {
    expect(rekeyItemIcons({ Coffee: '', 'category:Work': '' }, index, keep).icons).toEqual({
      'activity:coffee': '',
      [`category:${WORK}`]: '',
    })
  })

  test('a second run changes nothing', () => {
    const once = rekeyItemIcons(
      { Coffee: '☕', 'category:Work > Programming': '💻', Nowhere: '❓', meditation: '🧘' },
      index,
      keep,
    )
    expect(rekeyItemIcons(once.icons, index, keep)).toEqual({ dropped: 0, icons: once.icons, rekeyed: 0 })
    const dropped = rekeyItemIcons(once.icons, index, drop)
    expect(rekeyItemIcons(dropped.icons, index, drop)).toEqual({
      dropped: 0,
      icons: dropped.icons,
      rekeyed: 0,
    })
  })
})

describe('renamedActivityIcons', () => {
  test('moves the id key to the new name', () => {
    expect(
      renamedActivityIcons({ 'activity:sauna': '🧖', 'meal:lunch': '🥗' }, 'sauna', 'hot_sauna'),
    ).toEqual({
      'activity:hot_sauna': '🧖',
      'meal:lunch': '🥗',
    })
  })

  test('moves a plain name key from before, the id key winning over it', () => {
    expect(renamedActivityIcons({ sauna: '🔥' }, 'sauna', 'hot_sauna')).toEqual({
      'activity:hot_sauna': '🔥',
    })
    expect(renamedActivityIcons({ 'activity:sauna': '🧖', sauna: '🔥' }, 'sauna', 'hot_sauna')).toEqual({
      'activity:hot_sauna': '🧖',
    })
  })

  test('carries an explicit clear', () => {
    expect(renamedActivityIcons({ 'activity:sauna': '' }, 'sauna', 'hot_sauna')).toEqual({
      'activity:hot_sauna': '',
    })
  })

  test('is undefined when the type has no icon', () => {
    expect(renamedActivityIcons({ 'activity:yoga': '🧘' }, 'sauna', 'hot_sauna')).toBeUndefined()
  })
})
