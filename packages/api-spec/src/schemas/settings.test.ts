import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  effectiveSyncStaleDays,
  pushedStaleAlertSources,
  staleAlertSourceIds,
} from './data-sources-overview.ts'
import {
  calendarConfigInputSchema,
  calendarConfigSchema,
  calendarsInputSchema,
  defaultSearchIndexing,
  defaultStrengthHoldTimer,
  defaultStrengthWeightSteps,
  effectiveStrengthWeightStep,
  searchIndexingKinds,
  strengthWeightSteps,
  strengthWeightStepsByUnit,
  updateSettingsInputSchema,
  userSettingsResponseSchema,
} from './settings.ts'

const update = (morning: string | null, last_call: string | null) =>
  updateSettingsInputSchema.safeParse({ goal_streak_reminders: { last_call, morning } })

describe('goal_streak_reminders in a settings update', () => {
  it('takes a morning plan before the last call, or either one off', () => {
    assert.equal(update('07:00', '18:00').success, true)
    assert.equal(update(null, '06:00').success, true)
    assert.equal(update('23:55', null).success, true)
    assert.equal(update(null, null).success, true)
  })

  it('refuses a morning plan at or after the last call', () => {
    for (const [morning, last_call] of [
      ['18:00', '18:00'],
      ['19:00', '18:00'],
    ]) {
      const result = update(morning, last_call)
      assert.equal(result.success, false)
      assert.deepEqual(
        result.error?.issues.map((issue) => [issue.path, issue.message]),
        [[['goal_streak_reminders'], 'The morning plan must be earlier than the last call']],
      )
    }
  })

  it('still reads a stored pair in reverse order', () => {
    const stored = userSettingsResponseSchema.shape.goal_streak_reminders.safeParse({
      last_call: '18:00',
      morning: '19:00',
    })
    assert.equal(stored.success, true)
  })
})

describe('a calendar URL', () => {
  it('may be a webcal link, which the sync reads as https', () => {
    for (const url of [
      'https://calendar.example.org/basic.ics',
      'webcal://p01-caldav.icloud.com/published/2/abc',
      'webcals://calendar.example.org/basic.ics',
    ]) {
      assert.equal(calendarConfigInputSchema.safeParse({ name: 'Home', url }).success, true, url)
    }
    assert.equal(calendarConfigInputSchema.safeParse({ name: 'Home', url: 'not a url' }).success, false)
  })

  it('may be left out of an update, and is never in the answer', () => {
    assert.equal(calendarConfigInputSchema.safeParse({ name: 'Home' }).success, true)
    assert.equal(calendarConfigInputSchema.safeParse({ name: 'Home', url: '' }).success, false)
    assert.equal('url' in calendarConfigSchema.shape, false)
  })

  it('may be stood in for by the ref of the answer, 16 lowercase hex characters', () => {
    const accepts = (ref: unknown) => calendarConfigInputSchema.safeParse({ name: 'Home', ref }).success
    assert.equal(accepts('0123456789abcdef'), true)
    assert.equal(accepts(undefined), true)
    for (const ref of [
      '',
      '0123456789abcde',
      '0123456789abcdef0',
      '0123456789ABCDEF',
      '0123456789abcdeg',
      '0123456789abcdef\n',
      null,
    ]) {
      assert.equal(accepts(ref), false, JSON.stringify(ref))
    }
  })
})

describe("a calendar's sign-in", () => {
  const calendar = { name: 'Home', url: 'https://cloud.example.org/home.ics' }
  const messages = (input: Record<string, unknown>) =>
    calendarConfigInputSchema.safeParse({ ...calendar, ...input }).error?.issues.map((i) => i.message) ?? []

  it('is optional, and may be null or empty', () => {
    for (const input of [
      {},
      { password: null, username: null },
      { password: '', username: '' },
      { username: 'alice' },
      { password: 'secret', username: 'alice' },
    ]) {
      assert.deepEqual(messages(input), [])
    }
  })

  it('refuses a password without a user name', () => {
    for (const username of [undefined, null, '', ' ']) {
      assert.deepEqual(messages({ password: 'secret', username }), ['A calendar password needs a user name'])
    }
  })

  it('refuses a colon in the user name, which Basic Auth cannot carry', () => {
    assert.deepEqual(messages({ password: 'secret', username: 'al:ice' }), [
      'A calendar user name cannot contain a colon',
    ])
  })

  it('keeps the spaces of a password', () => {
    assert.equal(
      calendarConfigInputSchema.parse({ ...calendar, password: ' a b ', username: 'alice' }).password,
      ' a b ',
    )
  })

  it('reads back as whether a password is set, never the password', () => {
    const shown = { host: 'cloud.example.org', name: 'Home', ref: '0123456789abcdef' }
    assert.deepEqual(calendarConfigSchema.parse(shown), { ...shown, password_set: false })
    assert.equal('password' in calendarConfigSchema.shape, false)
  })

  it('reads back with a ref of 16 lowercase hex characters only', () => {
    for (const ref of ['', '0123456789abcde', '0123456789ABCDEF', '0123456789abcdeg', undefined]) {
      const shown = { host: 'cloud.example.org', name: 'Home', ref }
      assert.equal(calendarConfigSchema.safeParse(shown).success, false, JSON.stringify(ref))
    }
  })
})

describe('calendar names', () => {
  const named = (...names: string[]) =>
    names.map((name, i) => ({ name, url: `https://calendar.example.org/${i}.ics` }))

  it('must be unique, compared trimmed', () => {
    const result = updateSettingsInputSchema.safeParse({ calendars: named('Home', 'Work', ' Home ') })
    assert.deepEqual(
      result.error?.issues.map((i) => [i.path, i.message]),
      [[['calendars'], 'Calendar names must be unique: Home']],
    )
    assert.equal(calendarsInputSchema.safeParse(named('Home', 'home')).success, true)
  })

  it('must not be blank', () => {
    assert.equal(calendarsInputSchema.safeParse(named('  ')).success, false)
  })
})

describe('search_indexing', () => {
  it('reads as all off when nothing is stored', () => {
    const parsed = userSettingsResponseSchema.shape.search_indexing.parse(undefined)
    assert.deepEqual(parsed, defaultSearchIndexing)
    assert.deepEqual(
      searchIndexingKinds.map((kind) => parsed[kind]),
      searchIndexingKinds.map(() => false),
    )
  })

  it('takes a partial update', () => {
    const parsed = updateSettingsInputSchema.safeParse({ search_indexing: { articles: true } })
    assert.equal(parsed.success, true)
    assert.deepEqual(parsed.data?.search_indexing, { articles: true })
    assert.equal(updateSettingsInputSchema.safeParse({ search_indexing: {} }).success, true)
  })

  it('refuses an unknown kind, a value that is not a boolean, and null', () => {
    for (const search_indexing of [{ blog: true }, { posts: 'yes' }, { profile: null }, null]) {
      assert.equal(updateSettingsInputSchema.safeParse({ search_indexing }).success, false)
    }
  })
})

describe('sync_stale_days', () => {
  const parse = (sync_stale_days: unknown) => updateSettingsInputSchema.safeParse({ sync_stale_days })

  it('takes days per source, 0 for off, null for the default, or null for all', () => {
    assert.equal(parse({ garmin: null, oura: 5, owntracks: 0 }).success, true)
    assert.equal(parse(null).success, true)
  })

  it('refuses sources without the alert and days out of range', () => {
    for (const value of [{ weather: 3 }, { aurboda: 3 }, { oura: -1 }, { oura: 366 }, { oura: 2.5 }]) {
      assert.equal(parse(value).success, false, JSON.stringify(value))
    }
  })

  it('fills in 3 days for pulled sources and 7 for pushed ones, and keeps a stored value', () => {
    const defaults = effectiveSyncStaleDays({})
    for (const source of staleAlertSourceIds) {
      assert.equal(defaults[source], pushedStaleAlertSources.has(source) ? 7 : 3, source)
    }
    const stored = effectiveSyncStaleDays({ oura: 0, owntracks: 2 })
    assert.equal(stored.oura, 0)
    assert.equal(stored.owntracks, 2)
    assert.equal(stored.garmin, 3)
  })
})

describe('strength_rest_seconds and strength_weight_step', () => {
  const parse = (input: Record<string, unknown>) => updateSettingsInputSchema.safeParse(input)
  const messages = (input: Record<string, unknown>) =>
    parse(input).error?.issues.map((issue) => [issue.path, issue.message])

  it('takes the listed rest lengths and weight steps, and null', () => {
    for (const strength_rest_seconds of [60, 300, null]) {
      assert.equal(parse({ strength_rest_seconds }).success, true, String(strength_rest_seconds))
    }
    for (const strength_weight_step of [0.5, 5, 10, null]) {
      assert.equal(parse({ strength_weight_step }).success, true, String(strength_weight_step))
    }
  })

  it('refuses a rest length or a weight step outside the lists', () => {
    const rest = 'The rest length must be one of 60, 90, 120, 150, 180, 240, 300 seconds'
    const step = 'The weight step must be one of 0.5, 1, 2.5, 5, 10'
    assert.deepEqual(messages({ strength_rest_seconds: 75 }), [[['strength_rest_seconds'], rest]])
    assert.deepEqual(messages({ strength_rest_seconds: 0 }), [[['strength_rest_seconds'], rest]])
    assert.equal(parse({ strength_rest_seconds: 120.5 }).success, false)
    assert.deepEqual(messages({ strength_weight_step: 2 }), [[['strength_weight_step'], step]])
    assert.deepEqual(messages({ strength_weight_step: 20 }), [[['strength_weight_step'], step]])
  })

  it('reads as 120 seconds and 2.5 when nothing is stored', () => {
    const { strength_rest_seconds, strength_weight_step } = userSettingsResponseSchema.shape
    assert.equal(strength_rest_seconds.parse(undefined), 120)
    assert.equal(strength_weight_step.parse(undefined), 2.5)
  })
})

describe('strength_hold_timer and strength_rest_sound', () => {
  const parse = (input: Record<string, unknown>) => updateSettingsInputSchema.safeParse(input)
  const { id: _, ...withoutId } = defaultStrengthHoldTimer

  it('takes a hold timer with or without an id, a rest sound, and null', () => {
    assert.equal(parse({ strength_hold_timer: defaultStrengthHoldTimer }).success, true)
    assert.equal(parse({ strength_hold_timer: withoutId }).success, true)
    assert.equal(parse({ strength_hold_timer: null }).success, true)
    assert.equal(parse({ strength_rest_sound: { sound: 'bell', strikes: 2 } }).success, true)
    assert.equal(parse({ strength_rest_sound: null }).success, true)
  })

  it('refuses a rest sound it does not know and a hold timer without its fields', () => {
    assert.equal(parse({ strength_rest_sound: { sound: 'horn', strikes: 1 } }).success, false)
    assert.equal(parse({ strength_rest_sound: { sound: 'bell', strikes: 6 } }).success, false)
    assert.equal(parse({ strength_hold_timer: { count_in_s: 5 } }).success, false)
  })

  it('reads as the built-in hold timer and no rest sound when nothing is stored', () => {
    const { strength_hold_timer, strength_rest_sound } = userSettingsResponseSchema.shape
    assert.deepEqual(strength_hold_timer.parse(undefined), defaultStrengthHoldTimer)
    assert.equal(strength_rest_sound.parse(undefined), null)
  })

  it('is a 5 s count-in with ticks, a beep to start, a gong at the goal and no bells', () => {
    assert.deepEqual(
      {
        at_length: defaultStrengthHoldTimer.at_length,
        bells: defaultStrengthHoldTimer.bells,
        count_in_s: defaultStrengthHoldTimer.count_in_s,
        count_in_ticks: defaultStrengthHoldTimer.count_in_ticks,
        end_sound: defaultStrengthHoldTimer.end_sound,
        start_sound: defaultStrengthHoldTimer.start_sound,
        vibrate: defaultStrengthHoldTimer.vibrate,
      },
      {
        at_length: 'keep_going',
        bells: [],
        count_in_s: 5,
        count_in_ticks: true,
        end_sound: { sound: 'gong', strikes: 1 },
        start_sound: { sound: 'beep', strikes: 1 },
        vibrate: false,
      },
    )
  })
})

describe('strength_plan_reminder_time', () => {
  const parse = (strength_plan_reminder_time: unknown) =>
    updateSettingsInputSchema.safeParse({ strength_plan_reminder_time }).success

  it('takes a time in five-minute steps, and null', () => {
    assert.equal(parse('07:05'), true)
    assert.equal(parse(null), true)
  })

  it('refuses anything else', () => {
    for (const time of ['7:00', '07:03', '24:00']) assert.equal(parse(time), false, time)
  })

  it('reads as 07:00 when nothing is stored', () => {
    assert.equal(userSettingsResponseSchema.shape.strength_plan_reminder_time.parse(undefined), '07:00')
  })
})

describe('strength_weight_unit', () => {
  it('takes kg, lb and null, and refuses anything else', () => {
    for (const strength_weight_unit of ['kg', 'lb', null]) {
      assert.equal(updateSettingsInputSchema.safeParse({ strength_weight_unit }).success, true)
    }
    assert.equal(updateSettingsInputSchema.safeParse({ strength_weight_unit: 'stone' }).success, false)
  })

  it('reads as kg when nothing is stored', () => {
    assert.equal(userSettingsResponseSchema.shape.strength_weight_unit.parse(undefined), 'kg')
  })

  it("lists each unit's weight steps within the steps the input takes", () => {
    assert.deepEqual(strengthWeightStepsByUnit, { kg: [0.5, 1, 2.5, 5], lb: [1, 2.5, 5, 10] })
    assert.deepEqual(defaultStrengthWeightSteps, { kg: 2.5, lb: 5 })
    for (const step of [...strengthWeightStepsByUnit.kg, ...strengthWeightStepsByUnit.lb]) {
      assert.ok((strengthWeightSteps as readonly number[]).includes(step), String(step))
    }
  })

  it("keeps a step the unit offers and reads any other as the unit's default", () => {
    assert.equal(effectiveStrengthWeightStep(1, 'kg'), 1)
    assert.equal(effectiveStrengthWeightStep(10, 'lb'), 10)
    assert.equal(effectiveStrengthWeightStep(10, 'kg'), 2.5)
    assert.equal(effectiveStrengthWeightStep(0.5, 'lb'), 5)
    assert.equal(effectiveStrengthWeightStep(null, 'lb'), 5)
    assert.equal(effectiveStrengthWeightStep(undefined, 'kg'), 2.5)
  })
})
