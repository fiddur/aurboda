import { MCP_TWINS } from '../mcp-twins.ts'

interface OpenApiLike {
  paths?: object
}

const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete'])

/** The MCP tools of each operation key, the inverse of a tool-to-operations map. */
export const toolsByOperation = (
  twins: Readonly<Record<string, readonly string[]>>,
): Map<string, string[]> => {
  const byOperation = new Map<string, string[]>()
  for (const [tool, operations] of Object.entries(twins)) {
    for (const operation of operations) {
      byOperation.set(operation, [...(byOperation.get(operation) ?? []), tool])
    }
  }
  return byOperation
}

/**
 * The document with `x-mcp-tools` (sorted tool names) on every operation an MCP tool twins. An
 * operation key the document lacks is skipped here; `mcp-twins.test.ts` reports it.
 */
export const applyMcpTwins = <T extends OpenApiLike>(
  document: T,
  twins: Readonly<Record<string, readonly string[]>> = MCP_TWINS,
): T => {
  const byOperation = toolsByOperation(twins)
  const paths = Object.fromEntries(
    Object.entries(document.paths ?? {}).map(([path, item]) => [
      path,
      Object.fromEntries(
        Object.entries(item as Record<string, unknown>).map(([method, operation]) => {
          const tools = METHODS.has(method) ? byOperation.get(`${method.toUpperCase()} ${path}`) : undefined
          return [method, tools ? { ...(operation as object), 'x-mcp-tools': [...tools].sort() } : operation]
        }),
      ),
    ]),
  )
  return { ...document, paths }
}
