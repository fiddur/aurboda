import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { z } from 'zod'

import {
  queryScreenTimeToolSchema,
  type ScreenTimeView,
  topAppsQuerySchema,
  tzSchema,
  uncategorizedAppsQuerySchema,
} from '@aurboda/api-spec'

import { getProductivityBucketed } from '../db/index.ts'
import {
  assembleScreentimeBuckets,
  getTopApps,
  getUncategorizedApps,
  parseBucketSize,
  queryProductivity,
} from '../services/queries/index.ts'
import {
  errorResponse,
  type McpServer,
  parameterError,
  schemaMessage,
  type SyncProvider,
  tzJsonResponse,
} from './helpers.ts'

type ScreenTimeParams = Omit<z.output<typeof queryScreenTimeToolSchema>, 'view'> & { tz: string }

const screenTimeParameters: Record<ScreenTimeView, { needs?: string[]; takes?: string[] }> = {
  buckets: { needs: ['bucket'] },
  records: {},
  top_apps: { takes: ['limit'] },
  uncategorized_apps: { takes: ['limit', 'titles'] },
}

export const registerScreenTimeTools = (server: McpServer, user: string, sync?: SyncProvider) => {
  const screenTimeOf: Record<ScreenTimeView, (params: ScreenTimeParams) => Promise<CallToolResult>> = {
    buckets: async ({ bucket = '', end, start, tz }) => {
      const { interval, ms: bucketMs } = parseBucketSize(bucket)
      const rows = await getProductivityBucketed(user, new Date(start), new Date(end), interval, tz)
      const buckets = assembleScreentimeBuckets(rows, bucketMs)
      return tzJsonResponse({ bucket, buckets, end, start, success: true }, tz)
    },
    records: async ({ end, start, tz }) => {
      const result = await queryProductivity(user, new Date(start), new Date(end), sync)
      return tzJsonResponse({ data: result.data, success: true }, tz)
    },
    top_apps: async ({ tz, ...given }) => {
      const query = topAppsQuerySchema.safeParse(given)
      if (!query.success) return errorResponse(schemaMessage(query.error))
      const { end, limit, start } = query.data
      const top = await getTopApps(user, { end: new Date(end), start: new Date(start) }, limit)
      return tzJsonResponse({ data: top, success: true }, tz)
    },
    uncategorized_apps: async ({ tz, ...given }) => {
      const { end, limit, start, titles } = uncategorizedAppsQuerySchema.parse(given)
      const data = await getUncategorizedApps(
        user,
        { end: new Date(end), start: new Date(start) },
        { limit, titles },
      )
      return tzJsonResponse({ data, success: true }, tz)
    },
  }

  server.tool(
    'query_screen_time',
    `Query screen time and productivity for a time range: the records, time per category and bucket, the most used apps, or the apps no category matches.
- records (default): application/website usage with productivity scores (from RescueTime).
- buckets: per time bucket the time spent in each category, stacked. Useful for visualizing time spent on different activities over time.
- top_apps: screen time grouped by app: total hours, the number of distinct apps and the most used apps with their hours. Records in screen-time categories marked as excluded from screen time (and their subcategories) are left out.
- uncategorized_apps: screen time that no screen-time category matches, grouped by app: the uncategorized total, the number of such apps, and the apps with most time first, each with its most used window titles. Use it to find what to add to a category rule with update_screentime_category.`,
    { ...queryScreenTimeToolSchema.shape, tz: tzSchema },
    async ({ end, start, tz, view = 'records', ...given }) => {
      const problem = parameterError(`view "${view}"`, given, screenTimeParameters[view])
      return problem ? errorResponse(problem) : screenTimeOf[view]({ end, start, tz, ...given })
    },
  )
}
