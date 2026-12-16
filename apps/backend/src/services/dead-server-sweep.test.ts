import { describe, expect, test } from 'vitest'

import { type DeadServerSweepDeps, removeFollowersOnDeadServers } from './dead-server-sweep.ts'

const followersOn: Record<string, Record<string, string[]>> = {
  'a.example': { alice: ['https://a.example/users/x', 'https://a.example/users/y'], bob: [] },
  'b.example': { alice: [], bob: ['https://b.example/users/z'] },
}

const sweepDeps = (calls: unknown[], overrides: Partial<DeadServerSweepDeps> = {}): DeadServerSweepDeps => ({
  audit: async (user, message, details) => {
    calls.push(['audit', user, message, details])
  },
  listDeadHosts: async () => ['a.example'],
  listUsers: async () => {
    calls.push(['listUsers'])
    return ['alice', 'bob']
  },
  logError: (message) => calls.push(['logError', message]),
  markFollowersRemoved: async (host) => {
    calls.push(['mark', host])
  },
  removeFollowersOnHost: async (user, host) => {
    calls.push(['remove', user, host])
    return (followersOn[host]?.[user] ?? []).map((actor_uri) => ({ actor_uri }))
  },
  ...overrides,
})

describe('removeFollowersOnDeadServers', () => {
  test('with no dead server, nothing is removed and no account is listed', async () => {
    const calls: unknown[] = []
    const result = await removeFollowersOnDeadServers(sweepDeps(calls, { listDeadHosts: async () => [] }))
    expect(result).toEqual({ followers: 0, hosts: 0 })
    expect(calls).toEqual([])
  })

  test('removes the followers on a dead server from every account, audits each affected one, then marks the server', async () => {
    const calls: unknown[] = []
    const result = await removeFollowersOnDeadServers(sweepDeps(calls))
    expect(result).toEqual({ followers: 2, hosts: 1 })
    const audits = calls.filter((call) => (call as unknown[])[0] === 'audit') as unknown[][]
    expect(audits).toHaveLength(1)
    const [, user, message, details] = audits[0]
    expect(user).toBe('alice')
    expect(message).toContain('a.example')
    expect(message).toContain('2')
    expect(details).toEqual({
      actor_uris: ['https://a.example/users/x', 'https://a.example/users/y'],
      inbox_host: 'a.example',
      removed: 2,
    })
    expect(calls.at(-1)).toEqual(['mark', 'a.example'])
  })

  test('marks a server only after every account’s removal', async () => {
    const calls: unknown[] = []
    await removeFollowersOnDeadServers(sweepDeps(calls))
    const names = calls.map((call) => (call as unknown[])[0])
    expect(names.lastIndexOf('remove')).toBeLessThan(names.indexOf('mark'))
  })

  test('a server where one account’s removal fails is not marked, and the rest carries on', async () => {
    const calls: unknown[] = []
    const deps = sweepDeps(calls, {
      listDeadHosts: async () => ['a.example', 'b.example'],
      removeFollowersOnHost: async (user, host) => {
        calls.push(['remove', user, host])
        if (user === 'alice' && host === 'a.example') throw new Error('db down')
        return (followersOn[host]?.[user] ?? []).map((actor_uri) => ({ actor_uri }))
      },
    })
    const result = await removeFollowersOnDeadServers(deps)
    expect(result).toEqual({ followers: 1, hosts: 1 })
    expect(calls).toContainEqual(['logError', '⚠️ Could not remove followers on a.example for alice:'])
    expect(calls).toContainEqual(['remove', 'bob', 'a.example'])
    expect(calls).not.toContainEqual(['mark', 'a.example'])
    expect(calls).toContainEqual(['mark', 'b.example'])
  })

  test('an audit that throws after the removal still marks the server', async () => {
    const calls: unknown[] = []
    const deps = sweepDeps(calls, {
      audit: async () => {
        throw new Error('audit down')
      },
    })
    const result = await removeFollowersOnDeadServers(deps)
    expect(result).toEqual({ followers: 2, hosts: 1 })
    expect(calls).toContainEqual([
      'logError',
      '⚠️ Could not audit the followers removed on a.example for alice:',
    ])
    expect(calls.at(-1)).toEqual(['mark', 'a.example'])
  })
})
