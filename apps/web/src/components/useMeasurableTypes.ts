import { useQuery } from '@tanstack/react-query'

import { type ActivityTypeDefinition, fetchActivityTypeDefinitions } from '../state/api'
import { measurableTypes } from '../utils/measures'

export const useMeasurableTypes = (): ActivityTypeDefinition[] => {
  const { data: definitions = [] } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 5 * 60 * 1000,
  })
  return measurableTypes(definitions)
}
