import { type DashboardConfig, defaultDashboardConfig } from '@aurboda/api-spec'

import { upsertUserSettings } from '../db/index.ts'
import { dashboardConfigError } from './dashboard-config.ts'
import { getSettings } from './settings.ts'

/** The home dashboard's layout: the stored one, else the default. */
export const getDashboardLayout = async (user: string): Promise<DashboardConfig> =>
  (await getSettings(user)).dashboard ?? defaultDashboardConfig

/** Stores the home dashboard's layout, unless a chart in it breaks a rule. */
export const setDashboardLayout = async (
  user: string,
  dashboard: DashboardConfig,
): Promise<{ dashboard: DashboardConfig } | { error: string }> => {
  const error = dashboardConfigError(dashboard)
  if (error) return { error }
  await upsertUserSettings(user, { dashboard })
  return { dashboard }
}

/** Forgets the stored layout, bringing back the default. */
export const resetDashboardLayout = async (user: string): Promise<DashboardConfig> => {
  await upsertUserSettings(user, {}, ['dashboard'])
  return defaultDashboardConfig
}
