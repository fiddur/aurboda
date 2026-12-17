/**
 * Garmin's connection notices: a deregistration and a change of what the user shares. They
 * are queued before the push is answered, like the data, and acted on by the queue's worker.
 */

import type { auditInfo, auditWarn } from '../../services/audit-log.ts'
import type { GarminGrantProbe } from './oauth-client.ts'

export const isGarminLifecycleType = (type: string): boolean =>
  type === 'deregistrations' || type === 'userPermissionsChange'

/** What the queue carries: no Garmin user id, no token. */
export interface GarminLifecycleJob {
  user: string
  deregistration: boolean
  /** The permission names of the latest change that carried them. */
  permissions?: string[]
}

/** The job for one user's notices in a push; undefined when they ask for nothing. Reads only the two lifecycle keys. */
export const garminLifecycleJob = (
  user: string,
  types: ReadonlyMap<string, readonly Record<string, unknown>[]>,
): GarminLifecycleJob | undefined => {
  const deregistration = (types.get('deregistrations')?.length ?? 0) > 0
  const latest = types.get('userPermissionsChange')?.findLast((item) => Array.isArray(item.permissions))
  const permissions = latest
    ? (latest.permissions as unknown[]).filter((p): p is string => typeof p === 'string')
    : undefined
  if (!deregistration && permissions === undefined) return undefined
  return { deregistration, user, ...(permissions === undefined ? {} : { permissions }) }
}

export interface GarminLifecycleDeps {
  probeGrant: (user: string) => Promise<GarminGrantProbe>
  /** What Garmin says the user shares now; null when it could not be asked. */
  currentPermissions: (user: string) => Promise<string[] | null>
  /** Drops the grant, the mapping and the push sync states without calling Garmin. */
  forgetGrant: (user: string) => Promise<void>
  /** Resolves true only when the stored scopes changed. */
  updateGrantScopes: (user: string, scopes: string[]) => Promise<boolean>
  getGarminUserIdByUsername: (user: string) => Promise<string | null>
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
}

const handleDeregistration = async (deps: GarminLifecycleDeps, user: string) => {
  const probe = await deps.probeGrant(user)
  if (probe.status === 'alive') {
    if (probe.garminUserId === (await deps.getGarminUserIdByUsername(user))) {
      await deps.auditInfo(user, 'auth', 'Garmin: deregistration ignored, the connection still works')
    } else {
      await deps.auditWarn(
        user,
        'auth',
        'Garmin: deregistration ignored, the connection belongs to another Garmin account',
      )
    }
    return
  }
  if (probe.status === 'gone') {
    await deps.forgetGrant(user)
    await deps.auditWarn(user, 'auth', 'Garmin: access removed from the Garmin side')
    return
  }
  await deps.auditWarn(user, 'auth', 'Garmin: could not check a deregistration; the connection is kept', {
    error: probe.error,
  })
}

/**
 * A check Garmin could not answer is audited and not thrown; anything else that fails is
 * thrown for the queue to retry, and both steps are safe to run again. A permission change stores
 * what Garmin says is shared when the job runs, not what the notice carried, so a retried job that
 * runs after a newer one cannot put back older permissions; the notice's list is the fallback when
 * Garmin cannot be asked.
 */
export const processGarminLifecycleJob = async (
  deps: GarminLifecycleDeps,
  { deregistration, permissions: notified, user }: GarminLifecycleJob,
): Promise<void> => {
  const permissions = notified && ((await deps.currentPermissions(user)) ?? notified)
  if (permissions && (await deps.updateGrantScopes(user, permissions))) {
    await deps.auditInfo(user, 'auth', 'Garmin: shared data changed', { permissions })
  }
  if (deregistration) await handleDeregistration(deps, user)
}
