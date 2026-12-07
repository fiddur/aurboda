import { auditError } from './audit-log.ts'

export type ComputedMetricRefreshers = Record<string, (user: string) => Promise<unknown>>

type AuditError = (
  user: string,
  category: 'data',
  message: string,
  details: Record<string, unknown>,
) => unknown

/** Runs every refresher for the user; one that throws is audited and the others still run. */
export const refreshComputedMetrics =
  (refreshers: ComputedMetricRefreshers, audit: AuditError = auditError) =>
  async (user: string): Promise<void> => {
    for (const [label, refresh] of Object.entries(refreshers)) {
      try {
        await refresh(user)
      } catch (err) {
        audit(user, 'data', `${label} refresh failed`, { error: String(err) })
      }
    }
  }
