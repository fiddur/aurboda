import { useQuery } from '@tanstack/react-query'

import type { WeightUnit } from '../utils/weightUnit'

import { STRENGTH_TYPE } from '../pages/Strength/constants'
import { fetchUserSettings } from '../state/api'
import { auth } from '../state/auth'

/** The unit the strength pages show weights in; kg until the settings load, and for a visitor. */
export const useWeightUnit = (): WeightUnit => {
  const { data } = useQuery({
    enabled: !!auth.value.token,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
    staleTime: 5 * 60 * 1000,
  })
  return data?.strength_weight_unit ?? 'kg'
}

/** The user's unit for the weights of a strength activity; kg for every other activity type. */
export const useActivityWeightUnit = (activityType: string): WeightUnit => {
  const unit = useWeightUnit()
  return activityType === STRENGTH_TYPE ? unit : 'kg'
}
