import { describe, expect, test } from 'vitest'

import { changedSettings, parentTypeOptions, typeSettings } from './typeSettings'

const current = {
  color: '#ff0000',
  display_category: 'wellness',
  display_name: 'Sauna',
  icon: '',
  parent_type: 'heat',
}

describe('typeSettings', () => {
  test('gives the colour in lower case, as a colour input does', () => {
    const def = {
      color: '#FF00AA',
      display_category: 'wellness',
      display_name: 'Sauna',
      is_builtin: false,
      name: 'sauna',
      show_on_timeline: true,
    }
    expect(typeSettings(def, 'sauna')).toEqual({
      color: '#ff00aa',
      display_category: 'wellness',
      display_name: 'Sauna',
      icon: '',
      parent_type: null,
    })
  })
})

describe('changedSettings', () => {
  test('holds only what differs, a cleared parent included', () => {
    expect(changedSettings(current, {})).toEqual({})
    expect(changedSettings(current, { color: '#ff0000', display_name: 'Sauna' })).toEqual({})
    expect(changedSettings(current, { color: '#00ff00', icon: '', parent_type: null })).toEqual({
      color: '#00ff00',
      parent_type: null,
    })
  })
})

describe('parentTypeOptions', () => {
  const def = (name: string, parent_type?: string) => ({
    display_name: name.toUpperCase(),
    name,
    parent_type,
  })

  test('leaves out the type itself and everything below it, sorted by label', () => {
    const definitions = [
      def('steam', 'sauna'),
      def('yoga'),
      def('sauna', 'heat'),
      def('birch_steam', 'steam'),
      def('heat'),
      def('hot_bath', 'heat'),
    ]
    expect(parentTypeOptions(definitions, 'sauna')).toEqual([
      { label: 'HEAT', value: 'heat' },
      { label: 'HOT_BATH', value: 'hot_bath' },
      { label: 'YOGA', value: 'yoga' },
    ])
    expect(parentTypeOptions(definitions, 'heat').map((o) => o.value)).toEqual(['yoga'])
  })

  test('ends on definitions that already loop', () => {
    expect(parentTypeOptions([def('a', 'b'), def('b', 'a'), def('c')], 'a').map((o) => o.value)).toEqual([
      'c',
    ])
  })
})
