import type { AddCheckInFormBody, CheckInQuestion } from '@aurboda/api-spec'

import { addCheckInFormBodySchema, scheduleSchema } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { fakeCheckInDeps } from './__fixtures__/check-in-deps.ts'
import {
  addCheckInForm,
  type CheckInDeps,
  checkInDueDedupeKey,
  deleteCheckInById,
  deleteCheckInFormById,
  getCheckInAdherence,
  listDue,
  metricTargetProblems,
  previewSchedule,
  queryCheckIns,
  raiseDueCheckIns,
  restoreCheckInById,
  restoreCheckInFormById,
  submitCheckIn,
  updateCheckInById,
  updateCheckInFormById,
} from './check-ins.ts'
import { loadMetricCatalog } from './metric-catalog.ts'

const USER = 'alice'
const MISSING = '99999999-9999-4999-8999-999999999999'

const rested: CheckInQuestion = {
  key: 'rested',
  logs_to: { metric: 'rested' },
  max: 5,
  min: 1,
  prompt: 'How rested?',
  required: true,
  type: 'scale',
}
const dose: CheckInQuestion = {
  key: 'dose',
  logs_to: { metric: 'ibuprofen_mg' },
  prompt: 'Dose',
  required: false,
  type: 'number',
  unit: 'mg',
}
const notes: CheckInQuestion = { key: 'notes', prompt: 'Notes', required: false, type: 'text' }

const body = (fields: Record<string, unknown>): AddCheckInFormBody => addCheckInFormBodySchema.parse(fields)

const unwrap = <T>(outcome: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!outcome.ok) throw new Error(outcome.error)
  return outcome.value
}

const addForm = async (deps: CheckInDeps, fields: Record<string, unknown> = {}) =>
  unwrap(
    await addCheckInForm(deps, USER, body({ name: 'Morning', questions: [rested, dose, notes], ...fields })),
  )

describe('addCheckInForm', () => {
  test('creates a form at version 1', async () => {
    const { deps } = fakeCheckInDeps()
    const form = await addForm(deps)
    expect(form).toMatchObject({
      archived: false,
      deleted_at: null,
      name: 'Morning',
      notify: true,
      version: 1,
    })
  })

  test('copies a template, with overrides', async () => {
    const { deps } = fakeCheckInDeps()
    const form = unwrap(await addCheckInForm(deps, USER, body({ name: 'Evening', template: 'mood_energy' })))
    expect(form.name).toBe('Evening')
    expect(form.questions.map((question) => question.key)).toEqual(['mood', 'energy', 'notes'])
  })

  test('refuses an unknown template', async () => {
    const { deps } = fakeCheckInDeps()
    const outcome = await addCheckInForm(deps, USER, body({ template: 'nope' }))
    expect(outcome).toMatchObject({ ok: false, status: 400 })
  })

  test('refuses a metric that cannot take check-in points', async () => {
    const { deps } = fakeCheckInDeps()
    const outcome = await addCheckInForm(
      deps,
      USER,
      body({ name: 'Steps', questions: [{ ...dose, logs_to: { metric: 'steps' }, unit: undefined }] }),
    )
    expect(outcome).toMatchObject({ ok: false, status: 400 })
  })
})

describe('metricTargetProblems', () => {
  const catalog = loadMetricCatalog()

  test('a new name is fine, a computed metric or a wrong unit is not', () => {
    expect(metricTargetProblems([rested], null, [], catalog)).toEqual([])
    expect(
      metricTargetProblems([{ ...rested, logs_to: { metric: 'steps' } }], null, [], catalog)[0],
    ).toContain('computed from other sources')
    expect(
      metricTargetProblems([{ ...dose, logs_to: { metric: 'weight' }, unit: 'mg' }], null, [], catalog),
    ).toHaveLength(1)
    expect(
      metricTargetProblems([{ ...dose, logs_to: { metric: 'weight' }, unit: 'kg' }], null, [], catalog),
    ).toEqual([])
  })

  test('a metric Aurboda calculates is refused', () => {
    expect(
      metricTargetProblems([{ ...rested, logs_to: { metric: 'strength_score' } }], null, [], catalog),
    ).toEqual([expect.stringContaining('"strength_score" is calculated by Aurboda and cannot be written.')])
  })
})

describe('updateCheckInFormById', () => {
  test('renaming or reordering keeps the version; changing a question bumps it', async () => {
    const { deps, versions } = fakeCheckInDeps()
    const form = await addForm(deps)
    const renamed = unwrap(await updateCheckInFormById(deps, USER, form.id, { name: 'Morning 2' }))
    expect(renamed.version).toBe(1)
    const reordered = unwrap(
      await updateCheckInFormById(deps, USER, form.id, { questions: [notes, dose, rested] }),
    )
    expect(reordered.version).toBe(1)
    expect(versions.get(form.id)![0]!.questions.map((q) => q.key)).toEqual(['notes', 'dose', 'rested'])
    const changed = unwrap(
      await updateCheckInFormById(deps, USER, form.id, {
        questions: [{ ...rested, prompt: 'Rested?' }, dose],
      }),
    )
    expect(changed.version).toBe(2)
    expect(versions.get(form.id)).toHaveLength(2)
  })

  test('a removed key cannot come back with another type', async () => {
    const { deps } = fakeCheckInDeps()
    const form = await addForm(deps)
    unwrap(await updateCheckInFormById(deps, USER, form.id, { questions: [rested, dose] }))
    const outcome = await updateCheckInFormById(deps, USER, form.id, {
      questions: [rested, dose, { ...notes, type: 'yes_no' }],
    })
    expect(outcome).toMatchObject({ ok: false, status: 400 })
    expect(outcome.ok ? '' : outcome.error).toContain('"notes"')
  })

  test('a score over a removed question is refused', async () => {
    const { deps } = fakeCheckInDeps()
    const form = await addForm(deps, { score: { metric: 'total', questions: ['rested'] } })
    const outcome = await updateCheckInFormById(deps, USER, form.id, { questions: [dose] })
    expect(outcome).toMatchObject({ ok: false, status: 400 })
  })

  test('a changed schedule, notify switched on or unarchiving restarts it from now', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-20T10:00:00Z') })
    const form = await addForm(fake.deps, { schedule: { times: ['08:00'] } })
    fake.setNow(new Date('2026-11-20T11:00:00Z'))
    await updateCheckInFormById(fake.deps, USER, form.id, { name: 'Renamed' })
    expect(fake.forms.get(form.id)!.schedule_not_before.toISOString()).toBe('2026-11-20T10:00:00.000Z')
    await updateCheckInFormById(fake.deps, USER, form.id, {
      schedule: scheduleSchema.parse({ times: ['09:00'] }),
    })
    expect(fake.forms.get(form.id)!.schedule_not_before.toISOString()).toBe('2026-11-20T11:00:00.000Z')
    fake.setNow(new Date('2026-11-20T12:00:00Z'))
    await updateCheckInFormById(fake.deps, USER, form.id, { notify: false })
    await updateCheckInFormById(fake.deps, USER, form.id, { notify: true })
    expect(fake.forms.get(form.id)!.schedule_not_before.toISOString()).toBe('2026-11-20T12:00:00.000Z')
  })

  test('404 for an unknown or deleted form', async () => {
    const { deps } = fakeCheckInDeps()
    expect(await updateCheckInFormById(deps, USER, MISSING, { name: 'X' })).toMatchObject({ status: 404 })
    expect(await updateCheckInFormById(deps, USER, 'not-a-uuid', { name: 'X' })).toMatchObject({
      status: 404,
    })
    const form = await addForm(deps)
    await deleteCheckInFormById(deps, USER, form.id)
    expect(await updateCheckInFormById(deps, USER, form.id, { name: 'X' })).toMatchObject({ status: 404 })
  })
})

describe('deleting and restoring forms', () => {
  test('a deleted form is listed only as deleted, and restoring restarts its schedule', async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps)
    expect((await deleteCheckInFormById(fake.deps, USER, form.id))?.deleted_at).not.toBeNull()
    expect(await deleteCheckInFormById(fake.deps, USER, form.id)).toBeNull()
    fake.setNow(new Date('2026-11-21T10:00:00Z'))
    const restored = await restoreCheckInFormById(fake.deps, USER, form.id)
    expect(restored?.deleted_at).toBeNull()
    expect(fake.forms.get(form.id)!.schedule_not_before.toISOString()).toBe('2026-11-21T10:00:00.000Z')
    expect(await restoreCheckInFormById(fake.deps, USER, form.id)).toBeNull()
  })
})

describe('submitCheckIn', () => {
  test('logs numeric answers as metric points at answered_at and creates new custom metrics', async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps)
    const checkIn = unwrap(
      await submitCheckIn(fake.deps, USER, {
        answered_at: '2026-11-20T07:00:00.000Z',
        answers: { dose: 400, notes: 'ok', rested: 4 },
        form_id: form.id,
      }),
    )
    expect(fake.points).toEqual([
      { metric: 'rested', time: '2026-11-20T07:00:00.000Z', value: 4 },
      { metric: 'ibuprofen_mg', time: '2026-11-20T07:00:00.000Z', unit: 'mg', value: 400 },
    ])
    expect(checkIn.logged).toEqual({
      dose: { metric: 'ibuprofen_mg', time: '2026-11-20T07:00:00.000Z' },
      rested: { metric: 'rested', time: '2026-11-20T07:00:00.000Z' },
    })
    expect(fake.customMetrics).toEqual([
      { description: 'Morning', name: 'rested', unit: 'score' },
      { description: 'Morning', name: 'ibuprofen_mg', unit: 'mg' },
    ])
    expect(checkIn).toMatchObject({ form_name: 'Morning', form_version: 1, status: 'answered' })
    expect(checkIn.questions.map((q) => q.key)).toEqual(['rested', 'dose', 'notes'])
  })

  test('0 and a missing answer log nothing', async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps)
    const checkIn = unwrap(
      await submitCheckIn(fake.deps, USER, { answers: { dose: 0, rested: 2 }, form_id: form.id }),
    )
    expect(Object.keys(checkIn.logged)).toEqual(['rested'])
  })

  test('logs the score and reports what could not be logged', async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps, {
      questions: [rested, { ...dose, logs_to: { metric: 'refused' } }],
      score: { factor: 2, metric: 'total', questions: ['rested'] },
    })
    const checkIn = unwrap(
      await submitCheckIn(fake.deps, USER, { answers: { dose: 1, rested: 3 }, form_id: form.id }),
    )
    expect(checkIn.score).toBe(6)
    expect(checkIn.logged._score).toMatchObject({ metric: 'total' })
    expect(checkIn.log_errors).toEqual([{ error: 'Refused', question_key: 'dose' }])
  })

  test('refuses bad answers and unknown or deleted forms', async () => {
    const { deps } = fakeCheckInDeps()
    const form = await addForm(deps)
    expect(await submitCheckIn(deps, USER, { answers: {}, form_id: form.id })).toMatchObject({ status: 400 })
    expect(await submitCheckIn(deps, USER, { answers: {}, form_id: MISSING })).toMatchObject({ status: 404 })
    await deleteCheckInFormById(deps, USER, form.id)
    expect(await submitCheckIn(deps, USER, { answers: { rested: 1 }, form_id: form.id })).toMatchObject({
      status: 404,
    })
  })

  test("marks the done slot's notification read", async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-20T07:10:00Z') })
    const form = await addForm(fake.deps, { schedule: { times: ['08:00', '20:00'] } })
    await submitCheckIn(fake.deps, USER, { answers: { rested: 3 }, form_id: form.id })
    expect(fake.markedRead).toEqual([[form.id, ['2026-11-20T07:00:00.000Z']]])
  })
})

describe('editing, deleting and restoring check-ins', () => {
  test('an edit replaces exactly the points the check-in wrote and is read against its version', async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps)
    fake.points.push({ metric: 'rested', time: '2026-11-19T07:00:00.000Z', value: 5 })
    const checkIn = unwrap(
      await submitCheckIn(fake.deps, USER, {
        answered_at: '2026-11-20T07:00:00.000Z',
        answers: { dose: 200, rested: 4 },
        form_id: form.id,
      }),
    )
    unwrap(await updateCheckInFormById(fake.deps, USER, form.id, { questions: [{ ...rested, max: 10 }] }))
    expect(await updateCheckInById(fake.deps, USER, checkIn.id, { answers: { rested: 8 } })).toMatchObject({
      status: 400,
    })
    const edited = unwrap(
      await updateCheckInById(fake.deps, USER, checkIn.id, {
        answered_at: '2026-11-20T07:30:00.000Z',
        answers: { rested: 2 },
      }),
    )
    expect(edited.form_version).toBe(1)
    expect(fake.points).toEqual([
      { metric: 'rested', time: '2026-11-19T07:00:00.000Z', value: 5 },
      { metric: 'rested', time: '2026-11-20T07:30:00.000Z', value: 2 },
    ])
    expect(edited.logged).toEqual({ rested: { metric: 'rested', time: '2026-11-20T07:30:00.000Z' } })
  })

  test('editing only the note leaves the points', async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps)
    const checkIn = unwrap(await submitCheckIn(fake.deps, USER, { answers: { rested: 4 }, form_id: form.id }))
    const edited = unwrap(await updateCheckInById(fake.deps, USER, checkIn.id, { note: 'slept badly' }))
    expect(edited.note).toBe('slept badly')
    expect(fake.points).toHaveLength(1)
  })

  test('deleting removes the points and restoring writes them again', async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps)
    const checkIn = unwrap(await submitCheckIn(fake.deps, USER, { answers: { rested: 4 }, form_id: form.id }))
    const deleted = await deleteCheckInById(fake.deps, USER, checkIn.id)
    expect(deleted?.deleted_at).not.toBeNull()
    expect(deleted?.logged).toEqual({})
    expect(fake.points).toEqual([])
    expect(await deleteCheckInById(fake.deps, USER, checkIn.id)).toBeNull()
    expect(await updateCheckInById(fake.deps, USER, checkIn.id, { note: 'x' })).toMatchObject({ status: 404 })
    const restored = unwrap(await restoreCheckInById(fake.deps, USER, checkIn.id))
    expect(restored.deleted_at).toBeNull()
    expect(fake.points).toHaveLength(1)
    expect(Object.keys(restored.logged)).toEqual(['rested'])
    expect(await restoreCheckInById(fake.deps, USER, checkIn.id)).toMatchObject({ status: 404 })
  })
})

describe('a 0 logged through log_zero', () => {
  test('is written, replaced on an edit, removed on a delete and written again on a restore', async () => {
    const fake = fakeCheckInDeps()
    const gap: CheckInQuestion = {
      key: 'gap',
      logs_to: { log_zero: true, metric: 'heel_to_buttock_left' },
      prompt: 'Heel to buttock, left',
      required: false,
      type: 'number',
      unit: 'cm',
    }
    const form = await addForm(fake.deps, { questions: [gap] })
    const checkIn = unwrap(
      await submitCheckIn(fake.deps, USER, {
        answered_at: '2026-11-20T07:00:00.000Z',
        answers: { gap: 0 },
        form_id: form.id,
      }),
    )
    expect(fake.points).toEqual([
      { metric: 'heel_to_buttock_left', time: '2026-11-20T07:00:00.000Z', unit: 'cm', value: 0 },
    ])
    expect(Object.keys(checkIn.logged)).toEqual(['gap'])
    unwrap(await updateCheckInById(fake.deps, USER, checkIn.id, { answers: { gap: 3 } }))
    expect(fake.points).toEqual([
      { metric: 'heel_to_buttock_left', time: '2026-11-20T07:00:00.000Z', unit: 'cm', value: 3 },
    ])
    unwrap(await updateCheckInById(fake.deps, USER, checkIn.id, { answers: { gap: 0 } }))
    expect(fake.points.map((point) => point.value)).toEqual([0])
    await deleteCheckInById(fake.deps, USER, checkIn.id)
    expect(fake.points).toEqual([])
    const restored = unwrap(await restoreCheckInById(fake.deps, USER, checkIn.id))
    expect(fake.points.map((point) => point.value)).toEqual([0])
    expect(Object.keys(restored.logged)).toEqual(['gap'])
  })
})

describe('Health Connect forgets the points a check-in no longer has', () => {
  const submit = async (fake: ReturnType<typeof fakeCheckInDeps>) => {
    const form = await addForm(fake.deps)
    return unwrap(
      await submitCheckIn(fake.deps, USER, {
        answered_at: '2026-11-20T07:00:00.000Z',
        answers: { dose: 200, rested: 4 },
        form_id: form.id,
      }),
    )
  }
  const at7 = '2026-11-20T07:00:00.000Z'

  test('deleting a check-in forgets all its points, and restoring forgets none', async () => {
    const fake = fakeCheckInDeps()
    const checkIn = await submit(fake)
    await deleteCheckInById(fake.deps, USER, checkIn.id)
    expect(fake.forgotten).toEqual(
      expect.arrayContaining([
        { metric: 'rested', time: at7 },
        { metric: 'ibuprofen_mg', time: at7 },
      ]),
    )
    expect(fake.forgotten).toHaveLength(2)
    fake.forgotten.length = 0
    unwrap(await restoreCheckInById(fake.deps, USER, checkIn.id))
    expect(fake.forgotten).toEqual([])
    expect(fake.points).toHaveLength(2)
  })

  test('an edit at the same time forgets only the answer it removed', async () => {
    const fake = fakeCheckInDeps()
    const checkIn = await submit(fake)
    unwrap(await updateCheckInById(fake.deps, USER, checkIn.id, { answers: { rested: 2 } }))
    expect(fake.forgotten).toEqual([{ metric: 'ibuprofen_mg', time: at7 }])
  })

  test('an edit that moves the time forgets every old point', async () => {
    const fake = fakeCheckInDeps()
    const checkIn = await submit(fake)
    unwrap(
      await updateCheckInById(fake.deps, USER, checkIn.id, {
        answered_at: '2026-11-20T07:30:00.000Z',
        answers: { dose: 200, rested: 4 },
      }),
    )
    expect(fake.forgotten).toHaveLength(2)
    expect(fake.forgotten.every(({ time }) => time === at7)).toBe(true)
  })

  test('editing only the note forgets nothing', async () => {
    const fake = fakeCheckInDeps()
    const checkIn = await submit(fake)
    unwrap(await updateCheckInById(fake.deps, USER, checkIn.id, { note: 'x' }))
    expect(fake.forgotten).toEqual([])
  })

  test('an edit whose points fail to write forgets every old point', async () => {
    const fake = fakeCheckInDeps()
    const checkIn = await submit(fake)
    const failingWrite: CheckInDeps['writePoints'] = async () => {
      throw new Error('points')
    }
    await expect(
      updateCheckInById({ ...fake.deps, writePoints: failingWrite }, USER, checkIn.id, {
        answers: { rested: 2 },
      }),
    ).rejects.toThrow('points')
    expect(fake.forgotten).toHaveLength(2)
  })
})

describe('queryCheckIns', () => {
  test('pages newest first with a cursor and filters by form', async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps)
    const other = await addForm(fake.deps, { name: 'Other' })
    for (const hour of ['06', '07', '08']) {
      await submitCheckIn(fake.deps, USER, {
        answered_at: `2026-11-20T${hour}:00:00.000Z`,
        answers: { rested: 3 },
        form_id: form.id,
      })
    }
    await submitCheckIn(fake.deps, USER, { answers: { rested: 3 }, form_id: other.id })
    const first = await queryCheckIns(fake.deps, USER, { form_id: form.id, limit: 2 })
    expect(first.check_ins.map((c) => c.answered_at)).toEqual([
      '2026-11-20T08:00:00.000Z',
      '2026-11-20T07:00:00.000Z',
    ])
    expect(first.next_cursor).not.toBeNull()
    const second = await queryCheckIns(fake.deps, USER, {
      cursor: first.next_cursor!,
      form_id: form.id,
      limit: 2,
    })
    expect(second.check_ins.map((c) => c.answered_at)).toEqual(['2026-11-20T06:00:00.000Z'])
    expect(second.next_cursor).toBeNull()
  })

  test("a deleted form's check-ins stay listed with its name", async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps)
    await submitCheckIn(fake.deps, USER, { answers: { rested: 3 }, form_id: form.id })
    await deleteCheckInFormById(fake.deps, USER, form.id)
    const { check_ins } = await queryCheckIns(fake.deps, USER, { limit: 10 })
    expect(check_ins.map((c) => c.form_name)).toEqual(['Morning'])
  })
})

describe('listDue', () => {
  test("lists each scheduled form's slots of the current day with their state", async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-20T10:00:00Z') })
    const form = await addForm(fake.deps, { schedule: { times: ['08:00', '20:00', '00:30'] } })
    await addForm(fake.deps, { name: 'Unscheduled' })
    await addForm(fake.deps, { name: 'Archived', schedule: { times: ['09:00'] } }).then((archived) =>
      updateCheckInFormById(fake.deps, USER, archived.id, { archived: true }),
    )
    const due = await listDue(fake.deps, USER)
    expect(due.timezone).toBe('Europe/Stockholm')
    expect(due.slots.map((slot) => [slot.form_id, slot.time, slot.state, slot.date])).toEqual([
      [form.id, '08:00', 'due', '2026-11-20'],
      [form.id, '20:00', 'upcoming', '2026-11-20'],
      [form.id, '00:30', 'upcoming', '2026-11-20'],
    ])
  })

  test('takes a date, where everything not done is missed once over', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-20T10:00:00Z') })
    await addForm(fake.deps, { schedule: { times: ['08:00'] } })
    const due = await listDue(fake.deps, USER, '2026-11-18')
    expect(due.slots.map((slot) => slot.state)).toEqual(['missed'])
  })
})

describe('raiseDueCheckIns', () => {
  const schedule = { times: ['08:00', '20:00'] }

  test('raises a slot due within the hour, once per slot key, and not before the schedule began', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-20T06:00:00Z') })
    const form = await addForm(fake.deps, { schedule })
    fake.setNow(new Date('2026-11-20T07:05:00Z'))
    expect(await raiseDueCheckIns(fake.deps, USER)).toBe(1)
    expect(fake.raised).toEqual([
      {
        data: { form_id: form.id, scheduled_for: '2026-11-20T07:00:00.000Z' },
        dedupe_key: checkInDueDedupeKey(form.id, { date: '2026-11-20', time: '08:00' }),
        link: `/check-ins/${form.id}?slot=2026-11-20T07%3A00%3A00.000Z`,
        title: 'Morning',
        type: 'check_in_due',
      },
    ])
    expect(fake.raised[0]!.dedupe_key).toBe(`check_in:${form.id}:2026-11-20:08:00`)
  })

  test('raises nothing more than an hour overdue, for a schedule made after the slot, or once done', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-20T07:30:00Z') })
    const form = await addForm(fake.deps, { schedule })
    expect(await raiseDueCheckIns(fake.deps, USER)).toBe(0)
    fake.forms.set(form.id, {
      ...fake.forms.get(form.id)!,
      schedule_not_before: new Date('2026-11-01T00:00:00Z'),
    })
    expect(await raiseDueCheckIns(fake.deps, USER)).toBe(1)
    fake.setNow(new Date('2026-11-20T08:00:00Z'))
    expect(await raiseDueCheckIns(fake.deps, USER)).toBe(0)
    fake.setNow(new Date('2026-11-20T07:30:00Z'))
    await submitCheckIn(fake.deps, USER, { answers: { rested: 3 }, form_id: form.id })
    expect(await raiseDueCheckIns(fake.deps, USER)).toBe(0)
  })

  test('a slot after midnight belongs to the day before and is raised on time', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-19T12:00:00Z') })
    const form = await addForm(fake.deps, { schedule: { times: ['00:30'] } })
    fake.setNow(new Date('2026-11-20T23:40:00Z'))
    expect(await raiseDueCheckIns(fake.deps, USER)).toBe(1)
    expect(fake.raised[0]!.dedupe_key).toBe(`check_in:${form.id}:2026-11-20:00:30`)
  })

  test('notify off, archived or deleted raises nothing', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-19T12:00:00Z') })
    const quiet = await addForm(fake.deps, { notify: false, schedule })
    const archived = await addForm(fake.deps, { schedule })
    await updateCheckInFormById(fake.deps, USER, archived.id, { archived: true })
    const deleted = await addForm(fake.deps, { schedule })
    await deleteCheckInFormById(fake.deps, USER, deleted.id)
    fake.setNow(new Date('2026-11-20T07:05:00Z'))
    expect(await raiseDueCheckIns(fake.deps, USER)).toBe(0)
    expect(quiet.notify).toBe(false)
  })
})

describe('the WHO-5 template', () => {
  const who5Answers = (key: string) =>
    Object.fromEntries(
      ['cheerful', 'calm', 'active', 'rested', 'interested'].map((question) => [question, key]),
    )

  test('a copy validates and logs its score to who_5, 0 to 100', async () => {
    const fake = fakeCheckInDeps()
    const form = unwrap(await addCheckInForm(fake.deps, USER, body({ template: 'who_5' })))
    expect(form).toMatchObject({
      name: 'WHO-5 Well-Being Index',
      schedule: { recurrence: 'FREQ=WEEKLY;INTERVAL=2', start_date: '2026-11-20' },
      score: { factor: 4, metric: 'who_5' },
    })
    const best = unwrap(
      await submitCheckIn(fake.deps, USER, {
        answered_at: '2026-11-20T07:00:00.000Z',
        answers: who5Answers('all'),
        form_id: form.id,
      }),
    )
    expect(best.score).toBe(100)
    const worst = unwrap(
      await submitCheckIn(fake.deps, USER, {
        answered_at: '2026-11-20T08:00:00.000Z',
        answers: who5Answers('none'),
        form_id: form.id,
      }),
    )
    expect(worst.score).toBe(0)
    expect(Object.keys(worst.logged)).toEqual(['_score'])
    expect(fake.points).toEqual([
      { metric: 'who_5', time: '2026-11-20T07:00:00.000Z', value: 100 },
      { metric: 'who_5', time: '2026-11-20T08:00:00.000Z', value: 0 },
    ])
    expect(fake.customMetrics).toEqual([
      { description: 'WHO-5 Well-Being Index', name: 'who_5', unit: 'score' },
    ])
  })
})

const vitaminD: CheckInQuestion = {
  key: 'vitamin_d',
  logs_to: { activity_type: 'supplement', answer_field: 'dose', fields: { substance: 'vitamin D' } },
  prompt: 'Vitamin D',
  required: false,
  type: 'number',
  unit: 'µg',
}

const failing = (message: string) => async (): Promise<never> => {
  throw new Error(message)
}

describe('logged stays true to what is stored when a step throws', () => {
  const setup = async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps, { questions: [rested, vitaminD] })
    const checkIn = unwrap(
      await submitCheckIn(fake.deps, USER, {
        answered_at: '2026-11-20T07:00:00.000Z',
        answers: { rested: 4, vitamin_d: 50 },
        form_id: form.id,
      }),
    )
    const row = () => fake.checkIns.get(checkIn.id)!
    return { ...fake, checkIn, row }
  }

  test('an edit whose points fail to write keeps neither the old points nor the old activities', async () => {
    const { checkIn, deps, row } = await setup()
    await expect(
      updateCheckInById({ ...deps, writePoints: failing('points') }, USER, checkIn.id, {
        answers: { rested: 2 },
      }),
    ).rejects.toThrow('points')
    expect(row()).toMatchObject({ activity_ids: {}, logged: {} })
  })

  test('an edit whose activity fails to add keeps the points it wrote', async () => {
    const { checkIn, deps, row } = await setup()
    await expect(
      updateCheckInById({ ...deps, addActivity: failing('activity') }, USER, checkIn.id, {
        answers: { rested: 2, vitamin_d: 25 },
      }),
    ).rejects.toThrow('activity')
    expect(row()).toMatchObject({
      activity_ids: {},
      logged: { rested: { metric: 'rested', time: '2026-11-20T07:00:00.000Z' } },
    })
  })

  test('an edit whose old activity fails to delete keeps that activity', async () => {
    const { checkIn, deps, row } = await setup()
    await expect(
      updateCheckInById({ ...deps, deleteActivity: failing('delete') }, USER, checkIn.id, {
        answers: { rested: 2 },
      }),
    ).rejects.toThrow('delete')
    expect(row().logged).toEqual({})
    expect(row().activity_ids).toEqual({ vitamin_d: checkIn.activities.vitamin_d!.activity_id })
  })

  test('a delete whose soft delete fails leaves the check-in live with nothing logged', async () => {
    const { checkIn, deps, points, row } = await setup()
    await expect(
      deleteCheckInById({ ...deps, setCheckInDeleted: failing('soft delete') }, USER, checkIn.id),
    ).rejects.toThrow('soft delete')
    expect(points).toEqual([])
    expect(row()).toMatchObject({ deleted_at: null, logged: {} })
  })

  test('a restore whose activity fails to come back keeps the points it wrote again', async () => {
    const { checkIn, deps, row } = await setup()
    await deleteCheckInById(deps, USER, checkIn.id)
    await expect(
      restoreCheckInById({ ...deps, restoreActivity: failing('restore') }, USER, checkIn.id),
    ).rejects.toThrow('restore')
    expect(row().deleted_at).toBeNull()
    expect(Object.keys(row().logged)).toEqual(['rested'])
  })
})

describe('slot rules for skips', () => {
  const SLOT = '2026-11-20T07:00:00.000Z'
  const EVENING = '2026-11-20T19:00:00.000Z'

  const setup = async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-20T06:00:00Z') })
    const form = await addForm(fake.deps, { schedule: { times: ['08:00', '20:00'] } })
    fake.setNow(new Date('2026-11-20T21:00:00Z'))
    const skip = (scheduledFor: string) =>
      submitCheckIn(fake.deps, USER, {
        answers: {},
        form_id: form.id,
        scheduled_for: scheduledFor,
        status: 'skipped',
      }).then(unwrap)
    const answer = (scheduledFor: string) =>
      submitCheckIn(fake.deps, USER, {
        answers: { rested: 3 },
        form_id: form.id,
        scheduled_for: scheduledFor,
      }).then(unwrap)
    return { ...fake, answer, form, skip }
  }

  test('a skip cannot be restored onto a slot another check-in has closed since', async () => {
    const { answer, deps, skip } = await setup()
    const skipped = await skip(SLOT)
    await deleteCheckInById(deps, USER, skipped.id)
    await answer(SLOT)
    expect(await restoreCheckInById(deps, USER, skipped.id)).toMatchObject({
      error: 'This slot is already done',
      ok: false,
      status: 409,
    })
    expect((await queryCheckIns(deps, USER, { deleted: true, limit: 10 })).check_ins).toHaveLength(1)
  })

  test('restoring an answer to a slot removes the skips of it', async () => {
    const { answer, checkIns, deps, skip } = await setup()
    const answered = await answer(SLOT)
    await deleteCheckInById(deps, USER, answered.id)
    await skip(SLOT)
    unwrap(await restoreCheckInById(deps, USER, answered.id))
    expect([...checkIns.values()].map((row) => row.status)).toEqual(['answered'])
  })

  test('a restore of an answer that restores nothing keeps the skips of its slot', async () => {
    const { answer, checkIns, deps, skip } = await setup()
    const answered = await answer(SLOT)
    await deleteCheckInById(deps, USER, answered.id)
    await skip(SLOT)
    expect(
      await restoreCheckInById({ ...deps, setCheckInDeleted: async () => false }, USER, answered.id),
    ).toMatchObject({ status: 404 })
    expect([...checkIns.values()].map((row) => row.status).toSorted()).toEqual(['answered', 'skipped'])
  })

  test('a skip moves only to an open slot of its form, and never off its slot', async () => {
    const { answer, deps, skip } = await setup()
    const skipped = await skip(SLOT)
    expect(
      await updateCheckInById(deps, USER, skipped.id, { scheduled_for: '2026-11-20T08:00:00.000Z' }),
    ).toMatchObject({ error: 'scheduled_for is not a slot of this form', status: 400 })
    expect(await updateCheckInById(deps, USER, skipped.id, { scheduled_for: null })).toMatchObject({
      status: 400,
    })
    await answer(EVENING)
    expect(await updateCheckInById(deps, USER, skipped.id, { scheduled_for: EVENING })).toMatchObject({
      error: 'This slot is already done',
      status: 409,
    })
    expect(
      unwrap(await updateCheckInById(deps, USER, skipped.id, { scheduled_for: SLOT })).scheduled_for,
    ).toBe(SLOT)
  })

  test('a skip moves to another open slot', async () => {
    const { deps, skip } = await setup()
    const skipped = await skip(SLOT)
    expect(
      unwrap(await updateCheckInById(deps, USER, skipped.id, { scheduled_for: EVENING })).scheduled_for,
    ).toBe(EVENING)
  })
})

describe('activities a check-in logs', () => {
  const setup = async () => {
    const fake = fakeCheckInDeps()
    const form = await addForm(fake.deps, { questions: [rested, vitaminD] })
    const checkIn = unwrap(
      await submitCheckIn(fake.deps, USER, {
        answered_at: '2026-11-20T07:00:00.000Z',
        answers: { rested: 4, vitamin_d: 50 },
        form_id: form.id,
      }),
    )
    return { ...fake, activityId: checkIn.activities.vitamin_d!.activity_id, checkIn }
  }

  test('adding, deleting and restoring them tells deduction rules', async () => {
    const { checkIn, deps, mutated } = await setup()
    const at = new Date('2026-11-20T07:00:00.000Z')
    expect(mutated).toEqual([['supplement', at, at]])
    await deleteCheckInById(deps, USER, checkIn.id)
    unwrap(await restoreCheckInById(deps, USER, checkIn.id))
    expect(mutated).toEqual([
      ['supplement', at, at],
      ['supplement', at, at],
      ['supplement', at, at],
    ])
  })

  test('an override of one goes with it, and comes back on restore', async () => {
    const fake = await setup()
    const overrideOf = (targets: string[], id: string) =>
      fake.activities.set(id, {
        activity_type: 'supplement',
        data: {},
        deleted: false,
        external_id: id,
        id,
        override_target_ids: targets,
        start_time: new Date('2026-11-20T07:00:00.000Z'),
      })
    overrideOf([fake.activityId], 'override')
    overrideOf([fake.activityId, 'someone-else'], 'shared')
    await deleteCheckInById(fake.deps, USER, fake.checkIn.id)
    expect(fake.activities.get('override')!.deleted).toBe(true)
    expect(fake.activities.get('shared')!.deleted).toBe(false)
    unwrap(await restoreCheckInById(fake.deps, USER, fake.checkIn.id))
    expect(fake.activities.get('override')!.deleted).toBe(false)
  })

  test('an edit of the answers takes the override of the old activity with it', async () => {
    const fake = await setup()
    fake.activities.set('override', {
      activity_type: 'supplement',
      data: {},
      deleted: false,
      external_id: 'override',
      id: 'override',
      override_target_ids: [fake.activityId],
      start_time: new Date('2026-11-20T07:00:00.000Z'),
    })
    unwrap(
      await updateCheckInById(fake.deps, USER, fake.checkIn.id, { answers: { rested: 4, vitamin_d: 25 } }),
    )
    expect(fake.activities.get('override')!.deleted).toBe(true)
  })
})

describe('a fortnightly schedule', () => {
  const fortnightly = { recurrence: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', times: ['08:00'] }

  const addFortnightly = async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-16T05:00:00Z') })
    const form = await addForm(fake.deps, { schedule: fortnightly })
    return { fake, form }
  }

  test('saving a rule without a start sets it to the current day', async () => {
    const { fake, form } = await addFortnightly()
    expect(form.schedule).toMatchObject({
      recurrence: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO',
      start_date: '2026-11-16',
    })
    fake.setNow(new Date('2026-11-20T10:00:00Z'))
    const updated = unwrap(
      await updateCheckInFormById(fake.deps, USER, form.id, {
        schedule: scheduleSchema.parse({ recurrence: 'FREQ=MONTHLY', times: ['08:00'] }),
      }),
    )
    expect(updated.schedule).toMatchObject({ recurrence: 'FREQ=MONTHLY', start_date: '2026-11-20' })
    const kept = unwrap(
      await updateCheckInFormById(fake.deps, USER, form.id, {
        schedule: scheduleSchema.parse({ ...fortnightly, start_date: '2026-11-02' }),
      }),
    )
    expect(kept.schedule?.start_date).toBe('2026-11-02')
  })

  test('an unchanged rule sent again without its start keeps the stored start', async () => {
    const { fake, form } = await addFortnightly()
    fake.setNow(new Date('2026-11-20T10:00:00Z'))
    const updated = unwrap(
      await updateCheckInFormById(fake.deps, USER, form.id, {
        schedule: scheduleSchema.parse({ ...fortnightly, times: ['09:00'] }),
      }),
    )
    expect(updated.schedule).toMatchObject({ start_date: '2026-11-16', times: ['09:00'] })
  })

  test('an end before the defaulted start is refused', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-16T05:00:00Z') })
    const outcome = await addCheckInForm(
      fake.deps,
      USER,
      body({ name: 'Late', questions: [rested], schedule: { ...fortnightly, end_date: '2026-11-01' } }),
    )
    expect(outcome).toMatchObject({ ok: false, status: 400 })
  })

  test('its slot stays due on day 3 and is missed once the next occurrence starts', async () => {
    const { fake, form } = await addFortnightly()
    fake.setNow(new Date('2026-11-19T10:00:00Z'))
    expect((await listDue(fake.deps, USER)).slots).toMatchObject([
      { date: '2026-11-16', form_id: form.id, state: 'due', time: '08:00' },
    ])
    fake.setNow(new Date('2026-11-24T10:00:00Z'))
    expect((await listDue(fake.deps, USER, '2026-11-16')).slots.map((slot) => slot.state)).toEqual(['due'])
    fake.setNow(new Date('2026-11-30T05:00:00Z'))
    expect((await listDue(fake.deps, USER, '2026-11-16')).slots.map((slot) => slot.state)).toEqual(['missed'])
    expect((await listDue(fake.deps, USER)).slots).toMatchObject([{ date: '2026-11-30', state: 'upcoming' }])
  })

  test('an unscheduled answer on day 3 closes it and marks its notification read', async () => {
    const { fake, form } = await addFortnightly()
    fake.setNow(new Date('2026-11-19T10:00:00Z'))
    const checkIn = unwrap(await submitCheckIn(fake.deps, USER, { answers: { rested: 3 }, form_id: form.id }))
    expect(fake.markedRead.at(-1)).toEqual([form.id, ['2026-11-16T07:00:00.000Z']])
    expect((await listDue(fake.deps, USER)).slots).toEqual([])
    expect((await listDue(fake.deps, USER, '2026-11-16')).slots).toMatchObject([
      { check_in_id: checkIn.id, state: 'done' },
    ])
  })

  test('adherence counts a late answer inside the window as done', async () => {
    const { fake, form } = await addFortnightly()
    fake.setNow(new Date('2026-11-25T10:00:00Z'))
    await submitCheckIn(fake.deps, USER, { answers: { rested: 3 }, form_id: form.id })
    fake.setNow(new Date('2026-12-15T10:00:00Z'))
    const adherence = unwrap(
      await getCheckInAdherence(fake.deps, USER, form.id, { from: '2026-11-16', to: '2026-12-13' }),
    )
    expect(adherence.totals).toEqual({ done: 1, missed: 1, skipped: 0, upcoming: 0 })
    expect(
      adherence.days
        .filter((day) => day.done + day.missed > 0)
        .map((day) => [day.date, day.done, day.missed]),
    ).toEqual([
      ['2026-11-16', 1, 0],
      ['2026-11-30', 0, 1],
    ])
    expect(adherence.answered_check_ins).toBe(1)
    expect(adherence.questions.find((question) => question.key === 'rested')?.answered).toBe(1)
  })

  test('adherence counts a late answer as answered on the day of the slot it took', async () => {
    const { fake, form } = await addFortnightly()
    fake.setNow(new Date('2026-11-25T10:00:00Z'))
    await submitCheckIn(fake.deps, USER, { answers: { rested: 3 }, form_id: form.id })
    fake.setNow(new Date('2026-12-15T10:00:00Z'))

    const slotDay = unwrap(
      await getCheckInAdherence(fake.deps, USER, form.id, { from: '2026-11-16', to: '2026-11-16' }),
    )
    expect([slotDay.totals.done, slotDay.answered_check_ins]).toEqual([1, 1])

    const afterSlotDay = unwrap(
      await getCheckInAdherence(fake.deps, USER, form.id, { from: '2026-11-20', to: '2026-12-13' }),
    )
    expect([afterSlotDay.totals.done, afterSlotDay.answered_check_ins]).toEqual([0, 0])
    expect(afterSlotDay.questions.find((question) => question.key === 'rested')?.answered).toBe(0)
  })

  test('a rule that never occurs is refused on create, update and preview', async () => {
    const never = { recurrence: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30', times: ['08:00'] }
    const refused = { error: 'This recurrence never occurs', ok: false, status: 400 }
    const { fake, form } = await addFortnightly()

    expect(
      await addCheckInForm(fake.deps, USER, body({ name: 'Never', questions: [rested], schedule: never })),
    ).toMatchObject(refused)
    expect(
      await updateCheckInFormById(fake.deps, USER, form.id, {
        schedule: scheduleSchema.parse({ ...never, start_date: '2026-11-02' }),
      }),
    ).toMatchObject(refused)
    expect(
      await previewSchedule(fake.deps, USER, { count: 3, schedule: scheduleSchema.parse(never) }),
    ).toMatchObject(refused)
  })

  test('a daily schedule is listed on its own day only', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-16T05:00:00Z') })
    await addForm(fake.deps, { schedule: { recurrence: 'FREQ=DAILY', times: ['08:00'] } })
    fake.setNow(new Date('2026-11-17T05:00:00Z'))
    expect((await listDue(fake.deps, USER)).slots).toMatchObject([{ date: '2026-11-17', state: 'upcoming' }])
  })
})

describe('previewSchedule', () => {
  test('a rule: its summary, next dates from today, and that it stays due', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-12-09T10:00:00Z') })
    const preview = unwrap(
      await previewSchedule(fake.deps, USER, {
        count: 3,
        schedule: scheduleSchema.parse({ recurrence: 'FREQ=MONTHLY;BYDAY=-1FR', times: ['08:00'] }),
      }),
    )
    expect(preview).toEqual({
      next_dates: ['2026-12-25', '2027-01-29', '2027-02-26'],
      start_date: '2026-12-09',
      stays_due: true,
      summary: 'Monthly on the last Friday at 08:00, from 9 December 2026',
    })
  })

  test('weekdays without a rule', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-12-09T10:00:00Z') })
    const preview = unwrap(
      await previewSchedule(fake.deps, USER, {
        count: 2,
        schedule: scheduleSchema.parse({ times: ['08:00', '20:00'], weekdays: [1, 2, 3, 4, 5] }),
      }),
    )
    expect(preview).toEqual({
      next_dates: ['2026-12-09', '2026-12-10'],
      stays_due: false,
      summary: 'Every weekday at 08:00 and 20:00',
    })
  })
})

describe('getCheckInAdherence without a schedule', () => {
  test('counts an answer on the day it was answered', async () => {
    const fake = fakeCheckInDeps({ now: new Date('2026-11-18T10:00:00Z') })
    const form = await addForm(fake.deps)
    await submitCheckIn(fake.deps, USER, { answers: { rested: 3 }, form_id: form.id })
    fake.setNow(new Date('2026-11-20T10:00:00Z'))
    const answeredIn = async (from: string, to: string) =>
      unwrap(await getCheckInAdherence(fake.deps, USER, form.id, { from, to })).answered_check_ins
    expect(await answeredIn('2026-11-18', '2026-11-18')).toBe(1)
    expect(await answeredIn('2026-11-19', '2026-11-20')).toBe(0)
  })
})
