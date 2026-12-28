import { getTrainingLoadInputSchema, tzSchema } from '@aurboda/api-spec'

import { computeTrainingLoad, createTrainingLoadDeps } from '../services/training-load/index.ts'
import { jsonResponse, type McpServer, tzJsonResponse } from './helpers.ts'
import { toolErrorMessage } from './tool-errors.ts'

export const registerTrainingLoadTools = (server: McpServer, user: string) => {
  const deps = createTrainingLoadDeps()

  server.tool(
    'get_training_load',
    `Compute training load using the Banister impulse-response model with hourly resolution.

Returns hourly ATL (Acute Training Load / fatigue, 7-day EMA), CTL (Chronic Training Load / fitness, 42-day EMA),
and TSB (Training Stress Balance / form = CTL - ATL), plus per-hour training impulse (exercise TRIMP) and
activity impulse (scaled active calories), per-workout TRIMP scores, and recovery zone thresholds.

Two impulse sources per hour:
- training_impulse: TRIMP from exercise sessions (HR-based Banister formula or duration fallback)
- activity_impulse: active calories × scale factor (general movement load)

Workouts are sessions of exercise and its subtypes (running, yoga, strength training, custom exercise types);
each carries its activity_type, and an untitled one is titled after its type.

Each workout has trimp_basis: "hr" (from its average heart rate) or "duration_estimate" (no usable heart rate,
so duration × 0.5, a guess). estimated_impulse sums the workouts in the range: how many are estimated and what
share of their TRIMP (estimated_share) is estimated. When that share is high, say CTL/ATL/TSB are mostly guessed.

Recovery zones (based on historical CTL):
- Undertrained: ATL < balanced_min
- Balanced: balanced_min ≤ ATL ≤ balanced_max
- Strained: balanced_max < ATL ≤ strained_max
- Very Strained: ATL > strained_max

While the stored hours are being recomputed (after old data arrived or a rule changed), the result has
recomputing: true and no points or zones; ask again after a short wait (a few seconds).

Parameters can be configured in user settings (training_load).

Example: "Show my training load for the last 3 months"
→ start: 3 months ago, end: today`,
    { ...getTrainingLoadInputSchema.shape, tz: tzSchema },
    async ({ start, end, bucket_size, tz }) => {
      try {
        const result = await computeTrainingLoad(deps, user, new Date(start), new Date(end), bucket_size, tz)
        return tzJsonResponse({ data: result, success: true }, tz)
      } catch (error) {
        return jsonResponse({ error: toolErrorMessage('get_training_load', error), success: false })
      }
    },
  )
}
