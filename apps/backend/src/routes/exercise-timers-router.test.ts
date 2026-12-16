import type { Timer } from '@aurboda/api-spec'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { ExerciseTimerRow } from '../db/index.ts'

import { createExerciseTimersService, type ExerciseTimersStore } from '../services/exercise-timers.ts'
import { createExerciseTimersRouter } from './exercise-timers-router.ts'

const ID = '00000000-0000-4000-8000-000000000001'

const timerBody = {
  at_length: 'keep_going',
  bells: [],
  count_in_s: 5,
  count_in_ticks: true,
  end_sound: { sound: 'gong', strikes: 1 },
  length_s: null,
  start_sound: { sound: 'beep', strikes: 1 },
  vibrate: false,
}

const buildApp = () => {
  const rows = new Map<string, ExerciseTimerRow>()
  const key = (exercise: string) => exercise.trim().toLowerCase()
  const store: ExerciseTimersStore = {
    delete: async (_user, exercise) => rows.delete(key(exercise)),
    list: async () => [...rows.values()],
    upsert: async (_user, exercise, timer: Timer) => {
      const row = { exercise, timer, updated_at: new Date('2026-12-16T08:00:00.000Z') }
      rows.set(key(exercise), row)
      return row
    },
  }
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'alice'
    next()
  }
  app.use(
    '/exercise-timers',
    createExerciseTimersRouter(
      auth,
      createExerciseTimersService(store, () => ID),
    ) as unknown as express.RequestHandler,
  )
  return supertest(app)
}

describe('exercise timers router', () => {
  test('GET lists nothing before a timer is set', async () => {
    const response = await buildApp().get('/exercise-timers')
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ data: [], success: true })
  })

  test('PUT stores a timer with an id and GET lists it', async () => {
    const request = buildApp()
    const put = await request.put('/exercise-timers').send({ exercise: 'Dead hang', timer: timerBody })
    expect(put.status).toBe(200)
    expect(put.body).toEqual({
      data: { exercise: 'Dead hang', timer: { ...timerBody, id: ID } },
      success: true,
    })
    const get = await request.get('/exercise-timers')
    expect(get.body.data).toEqual([put.body.data])
  })

  test('DELETE clears it by name, ignoring case, and says when there was none', async () => {
    const request = buildApp()
    await request.put('/exercise-timers').send({ exercise: 'Dead hang', timer: timerBody })
    const first = await request.delete('/exercise-timers').query({ exercise: 'DEAD HANG' })
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ cleared: true, success: true })
    const again = await request.delete('/exercise-timers').query({ exercise: 'Dead hang' })
    expect(again.body).toEqual({ cleared: false, success: true })
  })

  test('a body without an exercise or with a bad timer is refused with 400', async () => {
    const request = buildApp()
    expect((await request.put('/exercise-timers').send({ timer: timerBody })).status).toBe(400)
    expect(
      (
        await request
          .put('/exercise-timers')
          .send({ exercise: 'Plank', timer: { ...timerBody, count_in_s: 999 } })
      ).status,
    ).toBe(400)
  })

  test('DELETE without an exercise is refused with 400', async () => {
    expect((await buildApp().delete('/exercise-timers')).status).toBe(400)
  })
})
