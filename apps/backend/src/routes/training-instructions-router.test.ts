import { TRAINING_INSTRUCTIONS_MAX_LENGTH } from '@aurboda/api-spec'
import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { TrainingInstructionsRecord } from '../db/index.ts'

import {
  createTrainingInstructionsService,
  type TrainingInstructionsStore,
} from '../services/training-instructions.ts'
import { createTrainingInstructionsRouter } from './training-instructions-router.ts'

const buildApp = () => {
  let row: TrainingInstructionsRecord | null = null
  const store: TrainingInstructionsStore = {
    clear: async () => {
      row = null
    },
    get: async () => row,
    set: async (_user, text) => {
      row = { text, updated_at: new Date('2026-12-15T08:00:00.000Z') }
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
    '/training-instructions',
    createTrainingInstructionsRouter(
      auth,
      createTrainingInstructionsService(store),
    ) as unknown as express.RequestHandler,
  )
  return supertest(app)
}

describe('training instructions router', () => {
  test('GET gives an empty text before any are written', async () => {
    const response = await buildApp().get('/training-instructions')
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ data: { text: '', updated_at: null }, success: true })
  })

  test('PUT stores the text and GET reads it back', async () => {
    const request = buildApp()
    const put = await request.put('/training-instructions').send({ text: 'Upper/lower, four days.' })
    expect(put.status).toBe(200)
    expect(put.body).toEqual({
      data: { text: 'Upper/lower, four days.', updated_at: '2026-12-15T08:00:00.000Z' },
      success: true,
    })

    const get = await request.get('/training-instructions')
    expect(get.body).toEqual(put.body)
  })

  test('PUT with an empty text clears them', async () => {
    const request = buildApp()
    await request.put('/training-instructions').send({ text: 'Something' })
    const cleared = await request.put('/training-instructions').send({ text: '' })
    expect(cleared.status).toBe(200)
    expect(cleared.body.data).toEqual({ text: '', updated_at: null })
  })

  test('a text over the limit is refused with 400', async () => {
    const response = await buildApp()
      .put('/training-instructions')
      .send({ text: 'x'.repeat(TRAINING_INSTRUCTIONS_MAX_LENGTH + 1) })
    expect(response.status).toBe(400)
    expect(response.body.success).toBe(false)
  })

  test('a body without text is refused with 400', async () => {
    const response = await buildApp().put('/training-instructions').send({})
    expect(response.status).toBe(400)
  })
})
