import { workoutEffortMetrics } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'

import { fetchMetricTimeSeriesWithSource } from '../../state/api'
import { unlessUnreachable } from '../../state/server-reach'
import { workoutEffortRows } from './workoutEfforts'

const EFFORT_STALE_TIME_MS = 5 * 60_000
const EFFORT_WINDOW_MS = 60_000

/** The workout's heart rate recovery and longest steady effort, a row each when Aurboda stored one. */
export const WorkoutEffortStatRows = ({ starts }: { starts: Date[] }) => {
  const from = new Date(Math.min(...starts.map((start) => start.getTime())))
  const to = new Date(Math.max(...starts.map((start) => start.getTime())) + EFFORT_WINDOW_MS)
  const { data } = useQuery({
    queryFn: async () =>
      (
        await Promise.all(
          workoutEffortMetrics.map((metric) =>
            fetchMetricTimeSeriesWithSource(metric, from, to).catch(unlessUnreachable([])),
          ),
        )
      ).flat(),
    queryKey: ['entity-workout-efforts', from.toISOString(), to.toISOString()],
    retry: false,
    staleTime: EFFORT_STALE_TIME_MS,
  })
  return (
    <>
      {workoutEffortRows(data ?? [], starts).map((row) => (
        <tr key={row.label}>
          <th scope="row">{row.label}</th>
          <td>{row.value}</td>
        </tr>
      ))}
    </>
  )
}
