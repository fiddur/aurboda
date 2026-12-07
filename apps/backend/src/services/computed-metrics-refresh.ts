import { auditError } from './audit-log.ts'

export interface ComputedMetricRefresher {
  label: string
  refresh: (user: string) => Promise<unknown>
}

type AuditError = (
  user: string,
  category: 'data',
  message: string,
  details: Record<string, unknown>,
) => unknown

/** Runs the refreshers for the user in the order given; one that throws is audited and the others still run. */
export const refreshComputedMetrics =
  (refreshers: readonly ComputedMetricRefresher[], audit: AuditError = auditError) =>
  async (user: string): Promise<void> => {
    for (const { label, refresh } of refreshers) {
      try {
        await refresh(user)
      } catch (err) {
        audit(user, 'data', `${label} refresh failed`, { error: String(err) })
      }
    }
  }
