import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import { runTrackTaskToolSchema, type TrackTask } from '@aurboda/api-spec'

import { defaultRouteOps, type RouteOps } from '../services/routes.ts'
import { defaultSegmentOps, type SegmentOps } from '../services/segments.ts'
import { defaultSuggestedSegmentOps, type SuggestedSegmentOps } from '../services/suggested-segments.ts'
import {
  backfillUserTracks,
  defaultTrackBackfillDeps,
  type TrackBackfillResult,
} from '../services/track-backfill.ts'
import { errorResponse, jsonResponse, type McpServer, parameterError } from './helpers.ts'

export interface TrackTaskOps {
  backfillTracks: (user: string) => Promise<TrackBackfillResult>
  matchRoutes: RouteOps['match']
  matchSegment: SegmentOps['match']
  scanSuggestedSegments: SuggestedSegmentOps['scan']
}

const defaultTrackTaskOps: TrackTaskOps = {
  backfillTracks: (user) => backfillUserTracks(user, defaultTrackBackfillDeps),
  matchRoutes: defaultRouteOps.match,
  matchSegment: defaultSegmentOps.match,
  scanSuggestedSegments: defaultSuggestedSegmentOps.scan,
}

export const registerTrackTaskTools = (
  server: McpServer,
  user: string,
  ops: TrackTaskOps = defaultTrackTaskOps,
) => {
  const tasks: Record<TrackTask, (segmentId?: string) => Promise<CallToolResult>> = {
    backfill_tracks: async () => jsonResponse(await ops.backfillTracks(user)),
    match_routes: async () => jsonResponse({ data: await ops.matchRoutes(user), success: true }),
    match_segment: async (segmentId) => {
      const result = await ops.matchSegment(user, segmentId!)
      return result ? jsonResponse({ data: result, success: true }) : errorResponse('Segment not found')
    },
    scan_suggested_segments: async () =>
      jsonResponse({ data: await ops.scanSuggestedSegments(user), success: true }),
  }

  server.tool(
    'run_track_task',
    `Run one of the tasks over GPS tracks again: build missing tracks, match routes, time a segment, or look for suggested segments. New tracks go through all of them automatically.
- backfill_tracks: build missing activity GPS tracks from stored raw records, Garmin activity details at full resolution and Strava polylines as shape-only tracks. Incremental: only activities without a track. Times the segments each written track covers. Returns counts written per source and skipped.
- match_routes: match every tracked activity without a route. Attaches it to a covering route of its type, or pairs it with another unrouted track and creates a route from the older one. Incremental and idempotent.
- match_segment: time every tracked activity of the type of the segment \`segment_id\` on it again, replacing its efforts. Returns the counts.
- scan_suggested_segments: look through tracked activities not yet looked at for stretches passed often. Runs for up to about 20 seconds; call again while remaining > 0. Returns scanned, suggested (new suggestions) and remaining.`,
    { ...runTrackTaskToolSchema.shape },
    async ({ segment_id, task }) => {
      const problem = parameterError(
        `task "${task}"`,
        { segment_id },
        { needs: task === 'match_segment' ? ['segment_id'] : [] },
      )
      return problem ? errorResponse(problem) : tasks[task](segment_id)
    },
  )
}
