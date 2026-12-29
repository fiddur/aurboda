import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'

import { discoverMcpTools } from './mcp-tools.ts'
import { MCP_TOOL_COUNT, MCP_TWINS, MCP_WITHOUT_TWIN } from './mcp-twins.ts'
import { openApiDocument } from './openapi-document.ts'
import { BACKEND_SRC, specEntries } from './route-coverage.ts'
import { SESSION_ONLY_OPERATIONS, SESSION_ONLY_TOOLS } from './session-only.ts'

const discovery = discoverMcpTools(BACKEND_SRC)
const tools = new Set(discovery.tools.map((t) => t.name))
const twinned = Object.keys(MCP_TWINS)
const withoutTwin = Object.keys(MCP_WITHOUT_TWIN)
const operations = new Set(specEntries(openApiDocument.paths))

const list = (entries: string[]) => entries.map((e) => `  ${e}`).join('\n')

describe('MCP tools against their REST twins', () => {
  it('reads every tool the backend registers', () => {
    assert.ok(discovery.tools.length > 0, `no MCP tools found under ${BACKEND_SRC}`)
    assert.deepEqual(
      discovery.problems,
      [],
      `src/mcp-tools.ts could not read the backend's MCP tools:\n${list(discovery.problems)}\n` +
        'Register each tool once, with a literal name, or teach the scanner the new shape.',
    )
  })

  it('are as many as MCP_TOOL_COUNT says', () => {
    assert.equal(
      tools.size,
      MCP_TOOL_COUNT,
      `The backend registers ${tools.size} MCP tools and MCP_TOOL_COUNT (src/mcp-twins.ts) says ${MCP_TOOL_COUNT}.\n` +
        'Before adding a tool, see whether an existing one can take it with a parameter or one more value of a ' +
        'parameter (docs/mcp-server.md, "Shaping a tool"). Then change the number.',
    )
  })

  it('maps every tool to a REST twin or says why it has none', () => {
    const unmapped = [...tools].filter((t) => !(t in MCP_TWINS) && !(t in MCP_WITHOUT_TWIN)).sort()
    assert.deepEqual(
      unmapped,
      [],
      `MCP tools in neither MCP_TWINS nor MCP_WITHOUT_TWIN (src/mcp-twins.ts):\n${list(unmapped)}\n` +
        'Add each with the REST operation(s) that do the same thing, or with the reason there is none.',
    )
  })

  it('names only tools the backend registers', () => {
    const stale = [...twinned, ...withoutTwin].filter((t) => !tools.has(t)).sort()
    assert.deepEqual(
      stale,
      [],
      `Entries in src/mcp-twins.ts for tools the backend no longer registers:\n${list(stale)}\nRemove them.`,
    )
  })

  it('puts no tool in both maps', () => {
    const both = twinned.filter((t) => t in MCP_WITHOUT_TWIN).sort()
    assert.deepEqual(both, [], `Tools both in MCP_TWINS and MCP_WITHOUT_TWIN:\n${list(both)}`)
  })

  it('gives every twinned tool at least one operation', () => {
    const empty = twinned.filter((t) => MCP_TWINS[t]?.length === 0)
    assert.deepEqual(empty, [], `Tools in MCP_TWINS with no operation:\n${list(empty)}`)
  })

  it('names only operations the OpenAPI document has', () => {
    const unknown = Object.entries(MCP_TWINS).flatMap(([tool, ops]) =>
      ops.filter((op) => !operations.has(op)).map((op) => `${tool}: ${op}`),
    )
    assert.deepEqual(
      unknown,
      [],
      `Operations in MCP_TWINS that src/openapi-document.ts does not define:\n${list(unknown)}\n` +
        'Use the key "METHOD /path" exactly as the spec writes the path.',
    )
  })

  it('refuses to an API token exactly the twins of the session-only operations', () => {
    const sessionOnly = new Set<string>(SESSION_ONLY_OPERATIONS)
    const twins = Object.entries(MCP_TWINS)
      .filter(([, ops]) => ops.some((op) => sessionOnly.has(op)))
      .map(([tool]) => tool)
      .sort()
    assert.deepEqual(
      [...SESSION_ONLY_TOOLS].sort(),
      twins,
      'SESSION_ONLY_TOOLS (src/session-only.ts) must be the MCP twins of SESSION_ONLY_OPERATIONS: ' +
        'the backend refuses those tools to an API token, as the REST guard refuses their twins.',
    )
  })
})

describe('discoverMcpTools', () => {
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-tools-'))
  fs.mkdirSync(path.join(srcDir, 'mcp/nested'), { recursive: true })
  fs.writeFileSync(path.join(srcDir, 'mcp.ts'), "server.tool('root_tool', 'Root', {}, async () => ({}))\n")
  fs.writeFileSync(
    path.join(srcDir, 'mcp/a-tools.ts'),
    [
      "server.tool('a_tool', 'A', {}, async () => ({}))",
      'server.registerTool(`b_tool`, {}, async () => ({}))',
      'server.tool(NAME, "Dynamic", {}, async () => ({}))',
      "server.tool('root_tool', 'Again', {}, async () => ({}))",
    ].join('\n'),
  )
  fs.writeFileSync(
    path.join(srcDir, 'mcp/nested/c-tools.ts'),
    "srv.tool('c_tool', 'C', {}, async () => ({}))\n",
  )
  fs.writeFileSync(
    path.join(srcDir, 'mcp/a-tools.test.ts'),
    "server.tool('test_only', 'T', {}, async () => ({}))\n",
  )
  const found = discoverMcpTools(srcDir)
  after(() => fs.rmSync(srcDir, { force: true, recursive: true }))

  it('finds tool() and registerTool() calls in mcp.ts and under mcp/, test files left out', () => {
    assert.deepEqual(found.tools.map((t) => `${t.name} ${t.file}:${t.line}`).sort(), [
      `a_tool ${path.join('mcp', 'a-tools.ts')}:1`,
      `b_tool ${path.join('mcp', 'a-tools.ts')}:2`,
      `c_tool ${path.join('mcp', 'nested', 'c-tools.ts')}:1`,
      'root_tool mcp.ts:1',
      `root_tool ${path.join('mcp', 'a-tools.ts')}:4`,
    ])
  })

  it('reports a name that is not a literal and a tool registered twice', () => {
    assert.deepEqual(found.problems, [
      `${path.join('mcp', 'a-tools.ts')}:3: tool() with a name that is not a string literal`,
      `${path.join('mcp', 'a-tools.ts')}:4: tool root_tool is already registered at mcp.ts:1`,
    ])
  })
})
