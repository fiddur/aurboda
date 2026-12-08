import type { RequestHandler } from 'express'

import {
  type BaseResponse,
  type DashboardDataQuery,
  dashboardDataQuerySchema,
  type DashboardDataResponse,
  type DashboardResponse,
  type DataPresenceQuery,
  dataPresenceQuerySchema,
  type DataPresenceResponse,
  type UpdateDashboardInput,
  updateDashboardInputSchema,
} from '@aurboda/api-spec'

import { getDashboardLayout, resetDashboardLayout, setDashboardLayout } from '../services/dashboard-layout.ts'
import { queryDataPresence } from '../services/data-presence.ts'
import { PeriodError } from '../services/periods.ts'
import { resolveDashboardView } from '../services/shared-dashboard-data.ts'
import { type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createDashboardRouter = (authMiddleware: RequestHandler): TypedRouter => {
  const router = typedRouter()
  router.get<Record<string, never>, DashboardResponse>('/', authMiddleware, async (req, res) => {
    res.json({ dashboard: await getDashboardLayout(req.user!), success: true })
  })

  router.get<Record<string, never>, DashboardDataResponse, unknown, DashboardDataQuery>(
    '/data',
    authMiddleware,
    validateQuery(dashboardDataQuerySchema),
    async (req, res) => {
      const user = req.user!
      const dashboard = await getDashboardLayout(user)
      try {
        const view = await resolveDashboardView(user, dashboard, req.query.period, 'owner')
        res.json({ ...view, success: true })
      } catch (error) {
        if (error instanceof PeriodError) {
          return res.status(400).json({ error: error.message, success: false })
        }
        throw error
      }
    },
  )

  router.get<Record<string, never>, DataPresenceResponse, unknown, DataPresenceQuery>(
    '/data-presence',
    authMiddleware,
    validateQuery(dataPresenceQuerySchema),
    async (req, res) => {
      res.json({ ...(await queryDataPresence(req.user!, req.query)), success: true })
    },
  )

  router.put<Record<string, never>, DashboardResponse | BaseResponse, UpdateDashboardInput>(
    '/',
    authMiddleware,
    validateBody(updateDashboardInputSchema),
    async (req, res) => {
      const result = await setDashboardLayout(req.user!, req.body)
      if ('error' in result) return res.status(400).json({ error: result.error, success: false })
      res.json({ ...result, success: true })
    },
  )

  router.post<Record<string, never>, DashboardResponse>('/reset', authMiddleware, async (req, res) => {
    res.json({ dashboard: await resetDashboardLayout(req.user!), success: true })
  })

  return router
}
