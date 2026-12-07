import type { QueryClient } from '@tanstack/react-query'

import { RUNNING_QUERY_KEY } from './runningModel'

const ACTIVITY_VIEW_KEYS = [
  'activities',
  'dashboardData',
  'dayview-activities',
  'entity-detail',
  'recent-activities',
]

/** After a timer starts, stops or is discarded: the running list and the views that draw activities. */
export const invalidateRunningViews = (queryClient: QueryClient): Promise<unknown> =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: [...RUNNING_QUERY_KEY] }),
    ...ACTIVITY_VIEW_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
    queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('timeline-') }),
  ])
