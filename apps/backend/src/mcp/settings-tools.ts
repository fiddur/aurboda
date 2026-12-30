import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { z } from 'zod'

import {
  getGoalsToolSchema,
  goalHistoryQuerySchema,
  type GoalView,
  setTagMappingBodySchema,
  updateSettingsInputSchema,
} from '@aurboda/api-spec'

import { getGoalHistory } from '../services/goal-history.ts'
import { getGoalStreaks } from '../services/goal-streaks.ts'
import { getGoalPreview, getGoalsProgress } from '../services/goals.ts'
import {
  getSettingsResponse,
  getTagMappings,
  type HrSettingsChanged,
  type ProfileChanged,
  setTagMapping,
  validateAndUpdateSettings,
} from '../services/settings.ts'
import { errorResponse, jsonResponse, type McpServer, parameterError } from './helpers.ts'

type GoalsParams = Omit<z.output<typeof getGoalsToolSchema>, 'view'>

const goalViewParameters: Record<GoalView, Parameters<typeof parameterError>[2]> = {
  history: { needs: ['id'], takes: ['bucket', 'lookback_days'] },
  preview: { needs: ['goal'] },
  progress: {},
  streaks: {},
}

export const registerSettingsTools = (
  server: McpServer,
  user: string,
  onHrSettingsChanged?: HrSettingsChanged,
  onProfileChanged?: ProfileChanged,
) => {
  server.tool(
    'get_user_settings',
    "Get user settings including birth date, effective HR zones, and timezone (tz). The tz field returns the user's time zone, from the phone while tz_follows_device is true or as chosen by hand otherwise — the tools that take a tz use it when tz is left out.",
    {},
    async () => {
      const result = await getSettingsResponse(user)
      return jsonResponse(result)
    },
  )

  server.tool(
    'update_user_settings',
    "Update user settings. Can set birth date (for age-based HR zones) and/or custom HR zone thresholds. Setting tz alone is a choice by hand: it turns tz_follows_device off, so the Android app's sync stops replacing it with the phone's zone; set tz_follows_device true to follow the phone again.",
    { ...updateSettingsInputSchema.shape },
    async (params) => {
      const result = await validateAndUpdateSettings(user, params, onHrSettingsChanged, onProfileChanged)
      return jsonResponse(result)
    },
  )

  server.tool(
    'set_tag_mapping',
    'Set a display name for a programmatic tag (UUID, tag_* prefix, etc.) and move its activities to the activity type of that name, creating the type when it does not exist yet.',
    { ...setTagMappingBodySchema.shape },
    async ({ name, tag_key, icon }) => {
      const mapping = await setTagMapping(user, tag_key, name, icon)
      return jsonResponse({ mapping, success: true })
    },
  )

  server.tool(
    'get_tag_mappings',
    'Get all current tag mappings (tag key -> display name) and the icons (`item_icons`, keyed `activity:<activity type name>`).',
    {},
    async () => {
      const result = await getTagMappings(user)
      return jsonResponse({ ...result, success: true })
    },
  )

  const goalsOf: Record<GoalView, (given: GoalsParams) => Promise<CallToolResult>> = {
    history: async ({ id = '', ...given }) => {
      const result = await getGoalHistory(user, id, goalHistoryQuerySchema.parse(given))
      return result ? jsonResponse(result) : errorResponse('Goal not found')
    },
    // parameterError has refused a preview without a goal.
    preview: async ({ goal }) => jsonResponse({ ...(await getGoalPreview(user, goal!)), success: true }),
    progress: async () => jsonResponse({ goals: await getGoalsProgress(user), success: true }),
    streaks: async () => jsonResponse({ streaks: await getGoalStreaks(user), success: true }),
  }

  server.tool(
    'get_goals',
    `Get the progress toward all user goals, their streaks, the history of one goal, or the current value of a goal that is not saved.
- progress (default): current value, min/max targets, and how much will be lost when the oldest day exits the rolling window.
- streaks: per goal, completed_days is the finished days in a row on target, ending yesterday (days before the goal's first data do not count); streak (absent when there is none) says whether today is open (on target yesterday, short today, with needed_today: what today needs), locked (on target today and it cannot fall before the day ends, with needed_tomorrow) or on_target, and the day count to show. Slower than progress: it walks each goal's history.
- history: value and on-target status (below/met/over) of the goal \`id\` per past day in the user's device timezone (UTC when unset), or with bucket=month the count of on-target days per month. A day's value is the goal's rolling window sum (metric goals), rolling window sum or max (measure goals) or EMA (trend goals) at the end of that day, judged against the goal's current min/max. Today is partial and not counted in the summary or months. summary.longest_streak is the longest run of completed on-target days in the range (the most recent when tied; days before the goal's first data do not count), absent when none was on target.
- preview: current value, unit and title of the goal given (what it measures, without id, min and max), as its progress would be. Nothing is saved.`,
    { ...getGoalsToolSchema.shape },
    async ({ view = 'progress', ...given }) => {
      const problem = parameterError(`view "${view}"`, given, goalViewParameters[view])
      return problem ? errorResponse(problem) : goalsOf[view](given)
    },
  )
}
