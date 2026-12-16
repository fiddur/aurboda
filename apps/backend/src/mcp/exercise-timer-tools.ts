import { clearExerciseTimerQuerySchema, setExerciseTimerBodySchema } from '@aurboda/api-spec'

import { createExerciseTimersService, type ExerciseTimersService } from '../services/exercise-timers.ts'
import { jsonResponse, type McpServer } from './helpers.ts'

export const registerExerciseTimerTools = (
  server: McpServer,
  user: string,
  service: ExerciseTimersService = createExerciseTimersService(),
) => {
  server.tool(
    'list_exercise_timers',
    "List the exercises that have a hold timer of their own (`exercise`, `timer`). A hold timer gives a timed hold (a plank, a dead hang) its count-in and sounds; an exercise not listed uses the default hold timer, `strength_hold_timer` in get_user_settings. The goal of a hold comes from the set, so a timer's `length_s` and `at_length` are not used.",
    {},
    async () => jsonResponse(await service.list(user)),
  )

  server.tool(
    'set_exercise_timer',
    "Set an exercise's own hold timer, replacing the one it had: `exercise` is the logged name (matched ignoring case), `timer` a timer as on an activity type (count_in_s, count_in_ticks, start_sound, bells, end_sound played at the hold's goal, vibrate; length_s and at_length are stored but not used). A missing timer id is filled in. Change it only when the user asks.",
    { ...setExerciseTimerBodySchema.shape },
    async (params) => jsonResponse(await service.set(user, params)),
  )

  server.tool(
    'clear_exercise_timer',
    "Clear an exercise's own hold timer, so it uses the default hold timer (`strength_hold_timer` in the user settings) again. `cleared` is false when it had none.",
    { ...clearExerciseTimerQuerySchema.shape },
    async ({ exercise }) => jsonResponse(await service.clear(user, exercise)),
  )
}
