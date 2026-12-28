import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { discoverBackendRoutes } from './backend-routes.ts'
import { isBearerOperation, operationsOf } from './endpoint-audience.ts'
import { openApiDocument } from './openapi-document.ts'
import {
  BACKEND_SRC,
  currentGaps,
  diffGaps,
  MANUAL_MOUNTS,
  matchKey,
  readKnownGaps,
  routeEntry,
  specEntries,
  UNDOCUMENTED_BY_DESIGN,
  withoutUndocumentedByDesign,
} from './route-coverage.ts'

const GAPS = 'packages/api-spec/undocumented-routes.json'

const discovery = discoverBackendRoutes(BACKEND_SRC, { manualMounts: MANUAL_MOUNTS })
const registered = discovery.routes.map(routeEntry)
const backend = withoutUndocumentedByDesign(registered)
const spec = specEntries(openApiDocument.paths)
const current = currentGaps(backend, spec)
const known = readKnownGaps()

const list = (entries: string[]) => entries.map((e) => `  ${e}`).join('\n')
const has = (entries: string[]) => {
  const keys = new Set(entries.map(matchKey))
  return (entry: string) => keys.has(matchKey(entry))
}

describe('backend routes against the OpenAPI spec', () => {
  it('reads every route the backend registers', () => {
    assert.deepEqual(
      discovery.problems,
      [],
      `src/backend-routes.ts could not read the backend's routes:\n${list(discovery.problems)}\n` +
        'Register routes with a literal path on a router that a use() mounts, or teach the scanner the new shape.',
    )
  })

  it('leaves out of the spec by design only routes the backend still serves', () => {
    const stale = UNDOCUMENTED_BY_DESIGN.map(({ entry }) => entry).filter(
      (entry) => !registered.includes(entry),
    )
    assert.deepEqual(
      stale,
      [],
      `Entries in UNDOCUMENTED_BY_DESIGN (src/route-coverage.ts) the backend no longer serves:\n${list(stale)}\n` +
        'Remove them from the list.',
    )
  })

  it('documents every route the backend serves', () => {
    const { added } = diffGaps(current.undocumented, known.undocumented)
    assert.deepEqual(
      added,
      [],
      `Routes the backend serves that the OpenAPI spec does not document:\n${list(added)}\n` +
        `Document each in packages/api-spec/src/openapi-document.ts. ${GAPS} only shrinks: do not add them there.`,
    )
  })

  it('lists no route in undocumented-routes.json that is documented or gone', () => {
    const { stale } = diffGaps(current.undocumented, known.undocumented)
    const served = has(backend)
    const reasons = stale.map((e) => `${e} (${served(e) ? 'now documented' : 'no longer served'})`)
    assert.deepEqual(
      reasons,
      [],
      `Entries under "undocumented" in ${GAPS} that no longer belong there:\n${list(reasons)}\n` +
        'Remove these lines from the file.',
    )
  })

  it('serves every operation the spec documents', () => {
    const { added } = diffGaps(current.spec_only, known.spec_only)
    assert.deepEqual(
      added,
      [],
      `Operations in the OpenAPI spec that the backend does not serve:\n${list(added)}\n` +
        'Remove a stale operation from packages/api-spec/src/openapi-document.ts, or serve it.',
    )
  })

  it('lists no operation under spec_only that is served or gone from the spec', () => {
    const { stale } = diffGaps(current.spec_only, known.spec_only)
    const documented = has(spec)
    const reasons = stale.map((e) => `${e} (${documented(e) ? 'now served' : 'no longer in the spec'})`)
    assert.deepEqual(
      reasons,
      [],
      `Entries under "spec_only" in ${GAPS} that no longer belong there:\n${list(reasons)}\n` +
        'Remove these lines from the file.',
    )
  })

  it('mounts what takes a token in lower case and without a parameter', () => {
    const bearer = operationsOf(openApiDocument.paths).filter(({ operation }) => isBearerOperation(operation))
    const carriesBearer = (mount: string) =>
      bearer.some(({ path }) => path === mount || path.startsWith(mount === '/' ? mount : `${mount}/`))
    const mounts = discovery.mounts.filter(carriesBearer)
    assert.ok(mounts.length > 50)
    assert.deepEqual(
      mounts.filter((mount) => /[A-Z:]/.test(mount)),
      [],
      'The backend looks up what a token needs by the mount as the caller typed it, in lower case (requestTokenNeed).',
    )
  })

  it('keeps undocumented-routes.json sorted', () => {
    assert.deepEqual(known.undocumented, [...new Set(known.undocumented)].sort())
    assert.deepEqual(known.spec_only, [...new Set(known.spec_only)].sort())
  })
})
