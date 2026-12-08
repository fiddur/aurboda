import type { RecentActivitiesQuery, RecentActivity } from '@aurboda/api-spec'

import type { ActivityTypeDefinition } from '../../state/api'

const TYPES_PARAM_MAX_LENGTH = 4000

export const recentTypesParams = (
  typeDefs: Pick<ActivityTypeDefinition, 'name' | 'parent_type'>[],
): Partial<RecentActivitiesQuery> => {
  const types = typeDefs
    .filter((def) => !def.parent_type)
    .map((def) => def.name)
    .join(',')
  return {
    limit: 20,
    lookback_days: 90,
    manual_only: true,
    window: 'latest',
    ...(types && types.length <= TYPES_PARAM_MAX_LENGTH ? { types } : {}),
  }
}

export const distinctRecentTypes = (activities: RecentActivity[], max = 4): string[] =>
  [...new Set(activities.map((activity) => activity.activity_type))].slice(0, max)
