import { useQuery } from '@tanstack/react-query'

import { type ActivityTypeDefinition, fetchActivityTypeDefinitions } from '../state/api'
import { measurableTypes } from '../utils/measures'

/** The activity types with list items to measure. */
export const useMeasurableTypes = (): ActivityTypeDefinition[] => {
  const { data: definitions = [] } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 5 * 60 * 1000,
  })
  return measurableTypes(definitions)
}
