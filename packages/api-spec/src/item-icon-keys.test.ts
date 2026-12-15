import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { activityIconKey, categoryIconKey, ITEM_ICON_PREFIXES } from './item-icon-keys.ts'

describe('item icon keys', () => {
  it('keys an activity type by its name and a category by its id', () => {
    assert.equal(activityIconKey('morning_walk'), 'activity:morning_walk')
    assert.equal(
      categoryIconKey('6f1c1f0e-1d2b-4c3a-9e8f-0a1b2c3d4e5f'),
      'category:6f1c1f0e-1d2b-4c3a-9e8f-0a1b2c3d4e5f',
    )
  })

  it('lists every prefix a key builder uses', () => {
    assert.ok(ITEM_ICON_PREFIXES.some((prefix) => activityIconKey('x').startsWith(prefix)))
    assert.ok(ITEM_ICON_PREFIXES.some((prefix) => categoryIconKey('x').startsWith(prefix)))
  })
})
