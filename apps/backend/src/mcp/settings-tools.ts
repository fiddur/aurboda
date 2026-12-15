import { goalHistoryQuerySchema, setTagMappingBodySchema, updateSettingsInputSchema } from '@aurboda/api-spec'
import { z } from 'zod'

import { getActivityTypeNames } from '../db/index.ts'
import { getGoalHistory } from '../services/goal-history.ts'
import { getGoalStreaks } from '../services/goal-streaks.ts'
import { getGoalsProgress } from '../services/goals.ts'
import {
  getSettingsResponse,
  getTagMappings,
  type HrSettingsChanged,
  type ProfileChanged,
  setTagMapping,
  validateAndUpdateSettings,
} from '../services/settings.ts'
import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

export const registerSettingsTools = (
  server: McpServer,
  user: string,
  onHrSettingsChanged?: HrSettingsChanged,
  onProfileChanged?: ProfileChanged,
) => {
  server.tool(
    'get_user_settings',
    "Get user settings including birth date, effective HR zones, and timezone (tz). The tz field returns the user's time zone, from the phone while tz_follows_device is true or as chosen by hand otherwise — use it as the tz parameter for all other tools that require it.",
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
    'get_unique_tags',
    'Get all activity type names that have been defined. Returns a list of type identifier strings.',
    {},
    async () => {
      const types = await getActivityTypeNames(user)
      return jsonResponse({ data: types, success: true })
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

  server.tool(
    'get_goal_progress',
    'Get progress toward all user goals. Returns current value, min/max targets, and how much will be lost when the oldest day exits the rolling window.',
    {},
    async () => {
      const goals = await getGoalsProgress(user)
      return jsonResponse({ goals, success: true })
    },
  )

  server.tool(
    'get_goal_streaks',
    "Get each goal's streak: completed_days is the finished days in a row on target, ending yesterday (days before the goal's first data do not count); streak (absent when there is none) says whether today is open (on target yesterday, short today, with needed_today: what today needs), locked (on target today and it cannot fall before the day ends, with needed_tomorrow) or on_target, and the day count to show. Slower than get_goal_progress: it walks each goal's history.",
    {},
    async () => {
      const streaks = await getGoalStreaks(user)
      return jsonResponse({ streaks, success: true })
    },
  )

  server.tool(
    'get_goal_history',
    "Get a goal's value and on-target status (below/met/over) per past day in the user's device timezone (UTC when unset), or with bucket=month the count of on-target days per month. A day's value is the goal's rolling window sum (metric goals), rolling window sum or max (measure goals) or EMA (trend goals) at the end of that day, judged against the goal's current min/max. Today is partial and not counted in the summary or months. summary.longest_streak is the longest run of completed on-target days in the range (the most recent when tied; days before the goal's first data do not count), absent when none was on target.",
    { id: z.string().uuid(), ...goalHistoryQuerySchema.shape },
    async ({ id, ...query }) => {
      const result = await getGoalHistory(user, id, query)
      return result ? jsonResponse(result) : errorResponse('Goal not found')
    },
  )
}
