import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  activityTypeDefinitionSchema,
  updateActivityTypeDefinitionBodySchema,
} from './activity-type-definitions.ts'
import {
  formatTimerLength,
  overdueStopTime,
  type Timer,
  timerActivityData,
  timerBellSchema,
  timerCues,
  timerInputSchema,
  timerNextCue,
  timerPhase,
  timerSchema,
  timerSummary,
} from './timers.ts'

const id = '00000000-0000-4000-8000-000000002452'

const timer = (over: Partial<Timer> = {}): Timer => ({
  at_length: 'stop',
  bells: [{ every_s: 120, sound: { sound: 'gong', strikes: 1 } }],
  count_in_s: 10,
  count_in_ticks: true,
  end_sound: { sound: 'bell', strikes: 3 },
  id,
  length_s: 720,
  start_sound: { sound: 'gong', strikes: 1 },
  vibrate: false,
  ...over,
})

const at = (s: number) => new Date(Date.UTC(2026, 11, 16, 8, 0, 0) + s * 1000)

describe('timer schemas', () => {
  it('accepts a full timer', () => {
    assert.equal(timerSchema.safeParse(timer()).success, true)
  })

  it('refuses stopping at the length with no length', () => {
    assert.equal(timerSchema.safeParse(timer({ length_s: null })).success, false)
    assert.equal(timerSchema.safeParse(timer({ at_length: 'keep_going', length_s: null })).success, true)
  })

  it('needs exactly one of every_s and at_s on a bell', () => {
    const sound = { sound: 'bell', strikes: 1 }
    assert.equal(timerBellSchema.safeParse({ sound }).success, false)
    assert.equal(timerBellSchema.safeParse({ at_s: 60, every_s: 60, sound }).success, false)
    assert.equal(timerBellSchema.safeParse({ at_s: 60, sound }).success, true)
    assert.equal(timerBellSchema.safeParse({ every_s: 4, sound }).success, false)
  })

  it('limits strikes to one to five and bells to ten', () => {
    assert.equal(timerSchema.safeParse(timer({ start_sound: { sound: 'bell', strikes: 6 } })).success, false)
    const bells = Array.from({ length: 11 }, () => ({
      at_s: 10,
      sound: { sound: 'beep' as const, strikes: 1 },
    }))
    assert.equal(timerSchema.safeParse(timer({ bells })).success, false)
  })

  it('lets an input leave out the id', () => {
    const { id: _id, ...rest } = timer()
    assert.equal(timerInputSchema.safeParse(rest).success, true)
    assert.equal(timerSchema.safeParse(rest).success, false)
  })

  it('refuses two timers with the same id on a type', () => {
    const timers = [timer(), timer()]
    assert.equal(updateActivityTypeDefinitionBodySchema.safeParse({ timers }).success, false)
    const { id: _id, ...fresh } = timer()
    assert.equal(
      updateActivityTypeDefinitionBodySchema.safeParse({ timers: [fresh, fresh, timer()] }).success,
      true,
    )
  })

  it('holds at most five timers on a type', () => {
    const timers = Array.from({ length: 6 }, (_, i) =>
      timer({ id: `00000000-0000-4000-8000-00000000000${i}` }),
    )
    assert.equal(updateActivityTypeDefinitionBodySchema.safeParse({ timers }).success, false)
    assert.equal(updateActivityTypeDefinitionBodySchema.safeParse({ timers: timers.slice(1) }).success, true)
    const definition = {
      color: '#123456',
      display_category: 'other',
      display_name: 'Meditation',
      is_builtin: false,
      name: 'meditation',
      show_on_timeline: true,
      timers,
    }
    assert.equal(activityTypeDefinitionSchema.safeParse(definition).success, false)
  })
})

describe('timerCues', () => {
  it("plays Fredrik's meditation: ticks, gong, a gong every 2 min, a triple bell at 12 min", () => {
    const cues = timerCues(timer())
    assert.deepEqual(
      cues.map((c) => [c.at_s, c.kind, c.sound, c.strike]),
      [
        [-3, 'tick', 'tick', 1],
        [-2, 'tick', 'tick', 1],
        [-1, 'tick', 'tick', 1],
        [0, 'start', 'gong', 1],
        [120, 'bell', 'gong', 1],
        [240, 'bell', 'gong', 1],
        [360, 'bell', 'gong', 1],
        [480, 'bell', 'gong', 1],
        [600, 'bell', 'gong', 1],
        [720, 'end', 'bell', 1],
        [721.4, 'end', 'bell', 2],
        [722.8, 'end', 'bell', 3],
      ],
    )
  })

  it('ticks only within the count-in, and only when asked', () => {
    assert.deepEqual(
      timerCues(timer({ count_in_s: 2 }))
        .filter((c) => c.kind === 'tick')
        .map((c) => c.at_s),
      [-2, -1],
    )
    assert.equal(timerCues(timer({ count_in_ticks: false })).filter((c) => c.kind === 'tick').length, 0)
    assert.equal(timerCues(timer({ count_in_s: 0 })).filter((c) => c.kind === 'tick').length, 0)
  })

  it('keeps one-off bells below the length', () => {
    const cues = timerCues(
      timer({
        bells: [
          { at_s: 300, sound: { sound: 'chime', strikes: 2 } },
          { at_s: 720, sound: { sound: 'chime', strikes: 1 } },
        ],
      }),
    )
    assert.deepEqual(
      cues.filter((c) => c.kind === 'bell').map((c) => [c.at_s, c.strike]),
      [
        [300, 1],
        [301.1, 2],
      ],
    )
  })

  it('rings an open-ended timer up to the horizon', () => {
    const cues = timerCues(timer({ at_length: 'keep_going', end_sound: null, length_s: null }), {
      horizon_s: 600,
    })
    assert.deepEqual(
      cues.filter((c) => c.kind === 'bell').map((c) => c.at_s),
      [120, 240, 360, 480, 600],
    )
    assert.equal(cues.filter((c) => c.kind === 'end').length, 0)
  })

  it("takes a length in place of the timer's own: the goal of a hold", () => {
    const hold = timer({ at_length: 'keep_going', bells: [], count_in_ticks: false, length_s: null })
    assert.deepEqual(
      timerCues(hold, { length_s: 45 }).map((c) => [c.at_s, c.kind]),
      [
        [0, 'start'],
        [45, 'end'],
        [46.4, 'end'],
        [47.8, 'end'],
      ],
    )
    assert.equal(timerCues(timer(), { length_s: null }).filter((c) => c.kind === 'end').length, 0)
    assert.deepEqual(timerCues(timer(), { length_s: undefined }), timerCues(timer()))
  })

  it('plays nothing for a silent timer', () => {
    assert.deepEqual(
      timerCues(timer({ bells: [], count_in_ticks: false, end_sound: null, start_sound: null })),
      [],
    )
  })
})

describe('timerNextCue and timerPhase', () => {
  it('names the next bell, then the end', () => {
    assert.deepEqual(timerNextCue(timer(), 0), { at_s: 120, kind: 'bell' })
    assert.deepEqual(timerNextCue(timer(), 120), { at_s: 240, kind: 'bell' })
    assert.deepEqual(timerNextCue(timer(), 650), { at_s: 720, kind: 'end' })
    assert.equal(timerNextCue(timer(), 720), undefined)
  })

  it('counts in until the start sound is due', () => {
    assert.deepEqual(timerPhase(timer(), null, at(0), at(3)), { phase: 'count_in', remaining_s: 7 })
  })

  it('runs from the start sound', () => {
    assert.deepEqual(timerPhase(timer(), at(10), at(0), at(262)), {
      elapsed_s: 252,
      length_s: 720,
      next: { at_s: 360, kind: 'bell' },
      phase: 'running',
    })
  })

  it('runs from the due start while the start has no time yet', () => {
    const phase = timerPhase(timer(), null, at(0), at(12))
    assert.equal(phase.phase, 'running')
    assert.equal(phase.phase === 'running' && phase.elapsed_s, 2)
  })

  it('is over past the length', () => {
    assert.deepEqual(timerPhase(timer(), at(0), at(0), at(732)), {
      elapsed_s: 732,
      over_s: 12,
      phase: 'over',
    })
  })

  it("measures against a length given in place of the timer's own", () => {
    assert.deepEqual(timerPhase(timer(), at(0), at(0), at(50), { length_s: 45 }), {
      elapsed_s: 50,
      over_s: 5,
      phase: 'over',
    })
    assert.deepEqual(timerPhase(timer({ bells: [] }), at(0), at(0), at(800), { length_s: null }), {
      elapsed_s: 800,
      length_s: null,
      phase: 'running',
    })
  })

  it('never ends an open-ended timer', () => {
    const open = timer({ at_length: 'keep_going', bells: [], end_sound: null, length_s: null })
    assert.deepEqual(timerPhase(open, at(0), at(0), at(99999)), {
      elapsed_s: 99999,
      length_s: null,
      phase: 'running',
    })
  })
})

describe('labels', () => {
  it('formats lengths', () => {
    assert.equal(formatTimerLength(45), '45 s')
    assert.equal(formatTimerLength(720), '12 min')
    assert.equal(formatTimerLength(150), '2 min 30 s')
    assert.equal(formatTimerLength(5400), '1 h 30 min')
    assert.equal(formatTimerLength(3600), '1 h')
  })

  it('summarises a timer, its name first', () => {
    assert.equal(timerSummary(timer()), '12 min · gong every 2 min')
    assert.equal(timerSummary(timer({ name: 'Morning sit' })), 'Morning sit')
    assert.equal(
      timerSummary(timer({ at_length: 'keep_going', bells: [], length_s: 1200 })),
      '20 min · keeps counting',
    )
    assert.equal(
      timerSummary(timer({ at_length: 'keep_going', length_s: null })),
      'Open-ended · gong every 2 min',
    )
    assert.equal(
      timerSummary(
        timer({
          bells: [
            { at_s: 300, sound: { sound: 'bowl', strikes: 1 } },
            { at_s: 600, sound: { sound: 'bowl', strikes: 1 } },
          ],
        }),
      ),
      '12 min · bowl at 5 min · +1 more',
    )
  })
})

describe('timerActivityData and overdueStopTime', () => {
  it('writes the timer facts', () => {
    assert.deepEqual(timerActivityData(timer()), {
      planned_length_s: 720,
      stops_at_length: true,
      timer_id: id,
    })
    assert.deepEqual(timerActivityData(timer({ at_length: 'keep_going', length_s: null })), {
      stops_at_length: false,
      timer_id: id,
    })
  })

  it('stops a timer that stops at its length once the length has passed', () => {
    const data = { in_progress: true, ...timerActivityData(timer()) }
    assert.equal(overdueStopTime(data, at(0), at(719)), null)
    assert.deepEqual(overdueStopTime(data, at(0), at(720)), at(720))
    assert.deepEqual(overdueStopTime(data, at(0), at(9000)), at(720))
  })

  it('leaves the others alone', () => {
    const keepGoing = { in_progress: true, ...timerActivityData(timer({ at_length: 'keep_going' })) }
    assert.equal(overdueStopTime(keepGoing, at(0), at(9000)), null)
    const stopped = { ...timerActivityData(timer()), in_progress: false }
    assert.equal(overdueStopTime(stopped, at(0), at(9000)), null)
    assert.equal(overdueStopTime({ in_progress: true }, at(0), at(9000)), null)
    assert.equal(overdueStopTime(undefined, at(0), at(9000)), null)
  })
})
