import { weatherMetrics } from '@aurboda/api-spec'

const EXCLUDED_METRICS = new Set<string>([
  'calories_active',
  'calories_basal',
  'calories_total',
  'distance',
  'floors_climbed',
  'hr_zone_0_sec',
  'hr_zone_1_sec',
  'hr_zone_2_sec',
  'hr_zone_3_sec',
  'hr_zone_4_sec',
  'hr_zone_5_sec',
  'intensity_minutes',
  'steps',
  'training_impulse',
  'activity_impulse',
  // Hourly ambient weather, shown in the activity's Weather row; weather_code is a category.
  ...weatherMetrics,
])

export const isChartedActivityMetric = (metric: string): boolean => !EXCLUDED_METRICS.has(metric)
