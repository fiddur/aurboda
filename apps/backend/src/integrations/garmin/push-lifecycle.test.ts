import { describe, expect, test, vi } from 'vitest'

import type { GarminGrantProbe } from './oauth-client.ts'

import {
  type GarminLifecycleDeps,
  garminLifecycleJob,
  isGarminLifecycleType,
  processGarminLifecycleJob,
} from './push-lifecycle.ts'

const GARMIN_USER = 'garmin-user-1'

const makeDeps = (
  options: {
    probe?: GarminGrantProbe
    mapping?: string | null
    calls?: string[]
    current?: string[] | null
  } = {},
) => {
  const calls = options.calls ?? []
  const stored: { scopes?: string[] } = {}
  const deps = {
    auditInfo: vi.fn(async () => {}),
    auditWarn: vi.fn(async () => {}),
    currentPermissions: vi.fn(async (_user: string): Promise<string[] | null> => options.current ?? null),
    forgetGrant: vi.fn(async (_user: string) => {
      calls.push('forget')
    }),
    getGarminUserIdByUsername: vi.fn(async (_user: string) =>
      options.mapping === undefined ? GARMIN_USER : options.mapping,
    ),
    probeGrant: vi.fn(async (_user: string): Promise<GarminGrantProbe> => {
      calls.push('probe')
      return options.probe ?? { garminUserId: GARMIN_USER, status: 'alive' }
    }),
    updateGrantScopes: vi.fn(async (_user: string, scopes: string[]): Promise<boolean> => {
      calls.push('scopes')
      const changed = JSON.stringify(scopes) !== JSON.stringify(stored.scopes)
      stored.scopes = scopes
      return changed
    }),
  }
  return deps satisfies GarminLifecycleDeps
}

describe('isGarminLifecycleType', () => {
  test('names the two connection notices only', () => {
    expect(isGarminLifecycleType('deregistrations')).toBe(true)
    expect(isGarminLifecycleType('userPermissionsChange')).toBe(true)
    expect(isGarminLifecycleType('dailies')).toBe(false)
  })
})

describe('garminLifecycleJob', () => {
  test('a deregistration alone carries no permissions key', () => {
    const job = garminLifecycleJob('alice', new Map([['deregistrations', [{ userId: GARMIN_USER }]]]))
    expect(job).toEqual({ deregistration: true, user: 'alice' })
    expect(job).not.toHaveProperty('permissions')
  })

  test('the latest change with permissions wins, and only its strings are kept', () => {
    const job = garminLifecycleJob(
      'alice',
      new Map([
        [
          'userPermissionsChange',
          [
            { permissions: ['MCT_EXPORT'], userId: GARMIN_USER },
            { permissions: ['HEALTH_EXPORT', 7, 'ACTIVITY_EXPORT'], userId: GARMIN_USER },
            { userId: GARMIN_USER },
          ],
        ],
      ]),
    )
    expect(job).toEqual({
      deregistration: false,
      permissions: ['HEALTH_EXPORT', 'ACTIVITY_EXPORT'],
      user: 'alice',
    })
  })

  test('an empty list of permissions is kept', () => {
    const job = garminLifecycleJob(
      'alice',
      new Map([['userPermissionsChange', [{ permissions: [], userId: GARMIN_USER }]]]),
    )
    expect(job).toEqual({ deregistration: false, permissions: [], user: 'alice' })
  })

  test('a permission change without permissions and no deregistration asks for nothing', () => {
    expect(
      garminLifecycleJob('alice', new Map([['userPermissionsChange', [{ userId: GARMIN_USER }]]])),
    ).toBeUndefined()
  })

  test('data types are ignored', () => {
    expect(garminLifecycleJob('alice', new Map([['dailies', [{ summaryId: 'sd-1' }]]]))).toBeUndefined()
  })
})

describe('processGarminLifecycleJob', () => {
  const deregistration = { deregistration: true, user: 'alice' }

  test('a deregistration is ignored while the grant still answers the connected Garmin account', async () => {
    const deps = makeDeps()
    await processGarminLifecycleJob(deps, deregistration)
    expect(deps.probeGrant).toHaveBeenCalledWith('alice')
    expect(deps.forgetGrant).not.toHaveBeenCalled()
    expect(deps.auditInfo).toHaveBeenCalledWith('alice', 'auth', expect.stringContaining('ignored'))
  })

  test('a deregistration is ignored when the grant belongs to another Garmin account', async () => {
    const deps = makeDeps({ probe: { garminUserId: 'garmin-user-2', status: 'alive' } })
    await processGarminLifecycleJob(deps, deregistration)
    expect(deps.forgetGrant).not.toHaveBeenCalled()
    expect(deps.auditWarn).toHaveBeenCalledWith(
      'alice',
      'auth',
      expect.stringContaining('another Garmin account'),
    )
  })

  test('a working grant with no mapping counts as another Garmin account', async () => {
    const deps = makeDeps({ mapping: null })
    await processGarminLifecycleJob(deps, deregistration)
    expect(deps.forgetGrant).not.toHaveBeenCalled()
    expect(deps.auditWarn).toHaveBeenCalledWith(
      'alice',
      'auth',
      expect.stringContaining('another Garmin account'),
    )
  })

  test('a deregistration is honoured when the grant is gone', async () => {
    const deps = makeDeps({ probe: { status: 'gone' } })
    await processGarminLifecycleJob(deps, deregistration)
    expect(deps.forgetGrant).toHaveBeenCalledWith('alice')
    expect(deps.auditWarn).toHaveBeenCalledWith(
      'alice',
      'auth',
      'Garmin: access removed from the Garmin side',
    )
    expect(deps.getGarminUserIdByUsername).not.toHaveBeenCalled()
  })

  test('a deregistration is left alone when Garmin could not be asked', async () => {
    const deps = makeDeps({ probe: { error: 'Garmin user id request 503', status: 'unknown' } })
    await expect(processGarminLifecycleJob(deps, deregistration)).resolves.toBeUndefined()
    expect(deps.forgetGrant).not.toHaveBeenCalled()
    expect(deps.getGarminUserIdByUsername).not.toHaveBeenCalled()
    expect(deps.auditWarn).toHaveBeenCalledWith('alice', 'auth', expect.any(String), {
      error: 'Garmin user id request 503',
    })
  })

  test('a permission change is stored as the grant scopes and audited by name', async () => {
    const deps = makeDeps()
    await processGarminLifecycleJob(deps, {
      deregistration: false,
      permissions: ['HEALTH_EXPORT', 'ACTIVITY_EXPORT'],
      user: 'alice',
    })
    expect(deps.updateGrantScopes).toHaveBeenCalledWith('alice', ['HEALTH_EXPORT', 'ACTIVITY_EXPORT'])
    expect(deps.auditInfo).toHaveBeenCalledWith('alice', 'auth', 'Garmin: shared data changed', {
      permissions: ['HEALTH_EXPORT', 'ACTIVITY_EXPORT'],
    })
    expect(deps.probeGrant).not.toHaveBeenCalled()
  })

  test('stores what Garmin shares now rather than the notice, so an older retried notice changes nothing (#2424)', async () => {
    const deps = makeDeps({ current: ['HEALTH_EXPORT'] })
    await processGarminLifecycleJob(deps, {
      deregistration: false,
      permissions: ['HEALTH_EXPORT'],
      user: 'alice',
    })
    await processGarminLifecycleJob(deps, {
      deregistration: false,
      permissions: ['HEALTH_EXPORT', 'ACTIVITY_EXPORT'],
      user: 'alice',
    })
    expect(deps.updateGrantScopes).toHaveBeenLastCalledWith('alice', ['HEALTH_EXPORT'])
    expect(deps.auditInfo).toHaveBeenCalledTimes(1)
  })

  test('a retry after a failed deregistration audits the permission change once', async () => {
    const deps = makeDeps({ probe: { status: 'gone' } })
    deps.forgetGrant.mockRejectedValueOnce(new Error('db down'))
    const job = { deregistration: true, permissions: ['HEALTH_EXPORT'], user: 'alice' }

    await expect(processGarminLifecycleJob(deps, job)).rejects.toThrow('db down')
    await processGarminLifecycleJob(deps, job)

    expect(deps.forgetGrant).toHaveBeenCalledTimes(2)
    expect(deps.auditInfo).toHaveBeenCalledExactlyOnceWith('alice', 'auth', 'Garmin: shared data changed', {
      permissions: ['HEALTH_EXPORT'],
    })
  })

  test('permissions are applied before the deregistration is checked', async () => {
    const calls: string[] = []
    const deps = makeDeps({ calls, probe: { status: 'gone' } })
    await processGarminLifecycleJob(deps, { deregistration: true, permissions: [], user: 'alice' })
    expect(calls).toEqual(['scopes', 'probe', 'forget'])
  })

  test('a failing step rejects, for the queue to retry', async () => {
    const deps = makeDeps()
    deps.updateGrantScopes.mockRejectedValueOnce(new Error('db down'))
    await expect(
      processGarminLifecycleJob(deps, { deregistration: true, permissions: [], user: 'alice' }),
    ).rejects.toThrow('db down')
    expect(deps.probeGrant).not.toHaveBeenCalled()
  })

  test('no audit names a Garmin user id', async () => {
    for (const probe of [
      { garminUserId: GARMIN_USER, status: 'alive' as const },
      { garminUserId: 'garmin-user-2', status: 'alive' as const },
      { status: 'gone' as const },
      { error: 'boom', status: 'unknown' as const },
    ]) {
      const deps = makeDeps({ probe })
      await processGarminLifecycleJob(deps, {
        deregistration: true,
        permissions: ['HEALTH_EXPORT'],
        user: 'alice',
      })
      expect(JSON.stringify([deps.auditInfo.mock.calls, deps.auditWarn.mock.calls])).not.toContain(
        'garmin-user-',
      )
    }
  })
})
