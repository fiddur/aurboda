import { describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { registerTrackTaskTools, type TrackTaskOps } from './track-task-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const SEGMENT = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'

const setup = (overrides: Partial<TrackTaskOps> = {}) => {
  const ops = {
    backfillTracks: vi.fn(async () => ({ garmin: 1, skipped: 2, strava: 3 })),
    matchRoutes: vi.fn(async () => ({ created: 1, matched: 2 })),
    matchSegment: vi.fn(async () => ({ activities: 2, efforts: 3 })),
    scanSuggestedSegments: vi.fn(async () => ({ remaining: 2, scanned: 10, suggested: 1 })),
    ...overrides,
  }
  let handler: ToolHandler | undefined
  const server = {
    tool: (_name: string, _description: string, _shape: unknown, run: ToolHandler) => (handler = run),
  } as unknown as McpServer
  registerTrackTaskTools(server, 'alice', ops)
  const run = async (params: Record<string, unknown>) => {
    const { content, isError } = await handler!(params)
    return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
  }
  const ran = () =>
    Object.entries(ops)
      .filter(([, op]) => vi.mocked(op).mock.calls.length > 0)
      .map(([name]) => name)
  return { ops, ran, run }
}

describe('run_track_task', () => {
  test.each([
    [{ task: 'backfill_tracks' }, 'backfillTracks', ['alice'], { garmin: 1, skipped: 2, strava: 3 }],
    [{ task: 'match_routes' }, 'matchRoutes', ['alice'], { data: { created: 1, matched: 2 }, success: true }],
    [
      { segment_id: SEGMENT, task: 'match_segment' },
      'matchSegment',
      ['alice', SEGMENT],
      { data: { activities: 2, efforts: 3 }, success: true },
    ],
    [
      { task: 'scan_suggested_segments' },
      'scanSuggestedSegments',
      ['alice'],
      { data: { remaining: 2, scanned: 10, suggested: 1 }, success: true },
    ],
  ] as const)('%j runs %s alone', async (params, name, args, answer) => {
    const { ops, ran, run } = setup()
    expect(await run(params)).toEqual(answer)
    expect(ran()).toEqual([name])
    expect(ops[name]).toHaveBeenCalledWith(...args)
  })

  test.each([
    [{ task: 'match_segment' }, 'task "match_segment" needs segment_id.'],
    [{ segment_id: SEGMENT, task: 'match_routes' }, 'task "match_routes" does not take segment_id.'],
    [{ segment_id: SEGMENT, task: 'backfill_tracks' }, 'task "backfill_tracks" does not take segment_id.'],
  ])('%j is refused, and runs nothing', async (params, error) => {
    const { ran, run } = setup()
    expect(await run(params)).toEqual({ error })
    expect(ran()).toEqual([])
  })

  test('match_segment reports a missing segment', async () => {
    const { run } = setup({ matchSegment: vi.fn(async () => null) })
    expect(await run({ segment_id: SEGMENT, task: 'match_segment' })).toEqual({ error: 'Segment not found' })
  })
})
