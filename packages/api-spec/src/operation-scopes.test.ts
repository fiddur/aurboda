import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isBearerOperation, operationKey, operationsOf } from './endpoint-audience.ts'
import { MCP_TWINS, MCP_WITHOUT_TWIN } from './mcp-twins.ts'
import { openApiDocument } from './openapi-document.ts'
import {
  isAdminTool,
  operationNeed,
  OPERATIONS_BY_SCOPE,
  OWN_GATE_OPERATIONS,
  PUBLIC_TWINS,
  toolNeeds,
} from './operation-scopes.ts'
import { SESSION_ONLY_OPERATIONS } from './session-only.ts'
import { isTokenScope, type TokenNeed, type TokenScope } from './token-scopes.ts'

const list = (entries: readonly string[]) => entries.map((e) => `  ${e}`).join('\n')

const bearerOperations = operationsOf(openApiDocument.paths)
  .filter(({ operation }) => isBearerOperation(operation))
  .map(({ method, path }) => operationKey(method, path))

const groups: readonly (readonly [string, readonly string[]])[] = [
  ...Object.entries(OPERATIONS_BY_SCOPE),
  ['own gate', OWN_GATE_OPERATIONS],
  ['session only', SESSION_ONLY_OPERATIONS],
]
const placed = new Map<string, string[]>()
for (const [name, operations] of groups) {
  for (const operation of operations) placed.set(operation, [...(placed.get(operation) ?? []), name])
}

const needOf = (operation: string): TokenNeed => {
  const [method = '', path = ''] = operation.split(' ')
  return operationNeed(method, path)
}

describe('the scope of every operation', () => {
  it('is chosen, once, for every bearer operation', () => {
    assert.ok(bearerOperations.length > 500)
    const missing = bearerOperations.filter((operation) => !placed.has(operation))
    assert.deepEqual(
      missing,
      [],
      `Bearer operations without a scope:\n${list(missing)}\nPut each in one list of src/operation-scopes.ts.`,
    )
    const twice = [...placed].filter(([, names]) => names.length !== 1).map(([o, names]) => `${o}: ${names}`)
    assert.deepEqual(twice, [], `Operations in more than one list:\n${list(twice)}`)
  })

  it('is given to bearer operations of the document only', () => {
    const known = new Set(bearerOperations)
    assert.deepEqual(
      [...placed.keys()].filter((operation) => !known.has(operation)),
      [],
    )
  })

  it('needs no scope that a token cannot have', () => {
    assert.deepEqual(
      Object.keys(OPERATIONS_BY_SCOPE).filter((scope) => !isTokenScope(scope)),
      [],
    )
  })

  it('is admin for /admin/ and nowhere else', () => {
    for (const operation of bearerOperations) {
      const admin = operation.includes(' /admin/') && !placed.get(operation)?.includes('session only')
      assert.equal(needOf(operation) === 'admin', admin, operation)
    }
  })
})

describe('read', () => {
  it('is GET operations and the POSTs that change nothing of the account', () => {
    assert.deepEqual(
      OPERATIONS_BY_SCOPE.read?.filter((operation) => !operation.startsWith('GET ')).toSorted(),
      [
        'POST /autoshare-rules/preview',
        'POST /check-ins/schedule-preview',
        'POST /correlations/continuous',
        'POST /correlations/event-probability',
        'POST /correlations/generic',
        'POST /deduction-rules/preview',
        'POST /feed/activities/{id}/preview',
        'POST /feed/articles/preview',
        'POST /feed/dashboards/preview',
        'POST /feed/exercises/preview',
        'POST /goals/preview',
      ],
    )
  })
})

describe('a GET that read does not open', () => {
  it('is every one that starts connecting a source', () => {
    const connecting = bearerOperations.filter((operation) => /^GET .*\/connect$/.test(operation))
    assert.ok(connecting.length > 5)
    for (const operation of connecting) assert.equal(needOf(operation), 'write:sources', operation)
  })

  it('is one of these: it shows a way into the account, asks another server with your sign-in, or is a step in connecting one', () => {
    const others = bearerOperations
      .filter((operation) => operation.startsWith('GET ') && !operation.includes(' /admin/'))
      .filter((operation) => !placed.get(operation)?.includes('session only'))
      .map((operation) => [operation, needOf(operation)] as const)
      .filter(([, need]) => need !== 'read')
    assert.deepEqual(Object.fromEntries(others.toSorted(([x], [y]) => (x < y ? -1 : 1))), {
      'GET /account/email': 'account',
      'GET /account/oidc/links': 'account',
      'GET /auth/dropbox/connect': 'write:sources',
      'GET /auth/garmin/oauth/connect': 'write:sources',
      'GET /auth/gravl/connect': 'write:sources',
      'GET /auth/oura/connect': 'write:sources',
      'GET /auth/strava/connect': 'write:sources',
      'GET /auth/tokens': 'account',
      'GET /auth/wahoo/connect': 'write:sources',
      'GET /auth/withings/connect': 'write:sources',
      'GET /dropbox/folder': 'write:sources',
      'GET /home-assistant/entities': 'write:sources',
      'GET /nextcloud': 'write:sources',
      'GET /nextcloud/calendars': 'write:sources',
      'GET /nextcloud/contacts': 'write:sources',
      'GET /nextcloud/files/folders': 'write:sources',
      'GET /notifications/push/subscriptions': 'account',
      'GET /oauth/clients/{client_id}': 'account',
      'GET /oauth/connections': 'account',
      'GET /recipe-sites/search': 'write:food',
      'GET /user/audit-log': 'account',
      'GET /webauthn/credentials': 'account',
    })
  })
})

describe('the description of an operation', () => {
  const descriptionOf = (operation: string) => {
    const [method = '', path = ''] = operation.split(' ')
    const item = openApiDocument.paths?.[path] as Record<string, { description?: string }> | undefined
    return item?.[method.toLowerCase()]?.description ?? ''
  }

  it('ends with the scopes that open it', () => {
    for (const [operation, note] of [
      ['GET /meals', 'An API token with scopes needs `read` or `account`.'],
      ['POST /meals', 'An API token with scopes needs `write:food` or `account`.'],
      ['GET /admin/users', 'An API token with scopes needs `admin`.'],
      ['POST /sync/activitywatch', 'needs `source:activitywatch` or `write:sources` or `account`.'],
    ] as const) {
      assert.ok(descriptionOf(operation).endsWith(note), `${operation}: ${descriptionOf(operation)}`)
    }
  })

  it('says for every bearer operation what a token needs there', () => {
    const silent = bearerOperations.filter(
      (operation) =>
        !/An API token with scopes needs `|Needs a signed-in session/.test(descriptionOf(operation)),
    )
    assert.deepEqual(silent, OWN_GATE_OPERATIONS)
  })
})

const USUAL_SCOPE_OF_TAG: Record<string, TokenScope> = {
  Activities: 'write:activities',
  'Archive imports': 'write:sources',
  Auth: 'account',
  Challenges: 'write:social',
  'Check-ins': 'write:activities',
  Feed: 'write:social',
  'Food items': 'write:food',
  'Health Bridge': 'write:sources',
  Locations: 'write:locations',
  Media: 'write:screen',
  Metrics: 'write:body',
  Notes: 'write:journal',
  Notifications: 'write:settings',
  People: 'write:journal',
  Productivity: 'write:screen',
  Reminders: 'write:activities',
  Reports: 'write:body',
  Routes: 'write:activities',
  Segments: 'write:activities',
  Settings: 'write:settings',
  Summary: 'write:social',
  Sync: 'write:sources',
  Tests: 'write:activities',
  Uploads: 'account',
}

describe('what neither read nor admin opens', () => {
  it('has the usual scope of its tag, except these', () => {
    const others = operationsOf(openApiDocument.paths)
      .map(({ method, operation, path }) => ({
        key: operationKey(method, path),
        tag: operation.tags?.[0] ?? '',
      }))
      .map(({ key, tag }) => ({ key, need: needOf(key), usual: USUAL_SCOPE_OF_TAG[tag] }))
      .filter(({ need, usual }) => !['admin', 'read', 'unlisted', usual].includes(need))
      .map(({ key, need }) => [key, need] as const)
    assert.deepEqual(Object.fromEntries(others), {
      'DELETE /notifications/push/subscriptions/{id}': 'account',
      'DELETE /recipe-sites/{id}': 'write:sources',
      'DELETE /shared-exercises/{id}': 'write:social',
      'GET /account/email': 'account',
      'GET /notifications/push/subscriptions': 'account',
      'GET /user/audit-log': 'account',
      'PATCH /recipe-sites/{id}': 'write:sources',
      'POST /account/email/verification': 'account',
      'POST /activities/{id}/resync-detail': 'write:sources',
      'POST /notifications/{id}/actions/{key}': 'account',
      'POST /recipe-sites': 'write:sources',
      'POST /recipe-sites/oauth/complete': 'write:sources',
      'POST /recipe-sites/{id}/connect': 'write:sources',
      'POST /recipe-sites/{id}/disconnect': 'write:sources',
      'POST /shared-exercises': 'write:social',
      'POST /sync/activitywatch': 'source:activitywatch',
      'PUT /shared-exercises/{id}': 'write:social',
    })
  })
})

describe('toolNeeds', () => {
  it('is what its REST twins need, each once', () => {
    assert.deepEqual(toolNeeds('add_meal'), ['write:food'])
    assert.deepEqual(toolNeeds('get_dashboard_data'), ['read'])
    assert.deepEqual(toolNeeds('reset_sync_state'), ['write:sources'])
    assert.deepEqual(toolNeeds('export_data_dump'), ['unlisted'])
    for (const tool of Object.keys(MCP_TWINS)) assert.ok(toolNeeds(tool)?.length, tool)
  })

  it('is read for a tool whose twin takes no token', () => {
    const bearer = new Set(bearerOperations)
    const twins = new Set(Object.values(MCP_TWINS).flat())
    assert.deepEqual([...twins].filter((twin) => !bearer.has(twin)).sort(), [...PUBLIC_TWINS].sort())
    assert.deepEqual(toolNeeds('get_changelog'), ['read'])
  })

  it('is null for a tool without a twin, one it does not know and a name every object has', () => {
    for (const tool of [...Object.keys(MCP_WITHOUT_TWIN), 'no_such_tool', 'constructor', '__proto__', '']) {
      assert.equal(toolNeeds(tool), null, tool)
    }
  })
})

describe('operationNeed', () => {
  it('reads the parameters of a route and of the document alike', () => {
    assert.equal(operationNeed('GET', '/activities/:id'), 'read')
    assert.equal(operationNeed('get', '/activities/{anything}'), 'read')
    assert.equal(operationNeed('DELETE', '/challenges/:id/members/:memberId'), 'write:social')
  })

  it('answers HEAD as GET, and a trailing slash as none', () => {
    assert.equal(operationNeed('HEAD', '/activities'), 'read')
    assert.equal(operationNeed('POST', '/activities/'), 'write:activities')
  })

  it('is unlisted for whatever is in no list, and for what no token may do', () => {
    for (const [method, path] of [
      ['GET', '/no-such-route'],
      ['GET', '/Activities'],
      ['GET', '/activities/abc'],
      ['GET', '/activities//'],
      ['OPTIONS', '/activities'],
      ['POST', '/api/activities'],
      ['GET', '/'],
      ['GET', ''],
      ['', ''],
    ] as const) {
      assert.equal(operationNeed(method, path), 'unlisted', `${method} ${path}`)
    }
    for (const operation of [...OWN_GATE_OPERATIONS, ...SESSION_ONLY_OPERATIONS]) {
      assert.equal(needOf(operation), 'unlisted', operation)
    }
  })

  it('keeps every operation apart when the names of the parameters are gone', () => {
    const anonymous = bearerOperations.map((operation) => operation.replaceAll(/\{\w+\}/g, '{}'))
    assert.equal(new Set(anonymous).size, bearerOperations.length)
  })
})

describe('isAdminTool', () => {
  it('is a tool with every twin under /admin/', () => {
    for (const tool of ['list_users', 'delete_user', 'add_oidc_provider', 'resend_post_updates']) {
      assert.equal(isAdminTool(tool), true, tool)
    }
    for (const tool of ['get_my_plan', 'describe_tools', 'no_such_tool', 'constructor']) {
      assert.equal(isAdminTool(tool), false, tool)
    }
  })

  it('is every tool that needs the admin scope', () => {
    const needAdmin = Object.keys(MCP_TWINS).filter((tool) => toolNeeds(tool)?.includes('admin'))
    assert.ok(needAdmin.length > 0)
    assert.deepEqual(
      needAdmin.filter((tool) => !isAdminTool(tool)),
      [],
    )
  })
})
