/**
 * Finds the MCP tools the backend registers by parsing `mcp.ts` and every file under `mcp/` with the
 * TypeScript compiler. A tool is registered by a `<server>.tool('name', …)` or
 * `<server>.registerTool('name', …)` call; the name has to be a literal for the scan to read it.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import ts from 'typescript'

export interface DiscoveredTool {
  name: string
  /** Relative to the backend's `src`. */
  file: string
  line: number
}

export interface McpToolDiscovery {
  tools: DiscoveredTool[]
  problems: string[]
}

const REGISTER_METHODS = new Set(['tool', 'registerTool'])

const isScannedFile = (fileName: string) =>
  fileName.endsWith('.ts') && !fileName.endsWith('.d.ts') && !fileName.endsWith('.test.ts')

const filesUnder = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && isScannedFile(entry.name))
        .map((entry) => path.join(entry.parentPath, entry.name))
    : []

const mcpFiles = (srcDir: string): string[] => {
  const entry = path.join(srcDir, 'mcp.ts')
  return [...(fs.existsSync(entry) ? [entry] : []), ...filesUnder(path.join(srcDir, 'mcp'))].sort()
}

const literalText = (node: ts.Expression | undefined): string | undefined =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined

export const discoverMcpTools = (backendSrcDir: string): McpToolDiscovery => {
  const tools: DiscoveredTool[] = []
  const problems: string[] = []

  for (const fileName of mcpFiles(backendSrcDir)) {
    const sf = ts.createSourceFile(fileName, fs.readFileSync(fileName, 'utf8'), ts.ScriptTarget.Latest, true)
    const file = path.relative(backendSrcDir, fileName)
    const lineOf = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        REGISTER_METHODS.has(node.expression.name.text)
      ) {
        const line = lineOf(node)
        const name = literalText(node.arguments[0])
        if (name === undefined) {
          problems.push(
            `${file}:${line}: ${node.expression.name.text}() with a name that is not a string literal`,
          )
        } else {
          tools.push({ file, line, name })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  const seen = new Map<string, DiscoveredTool>()
  for (const tool of tools) {
    const first = seen.get(tool.name)
    if (first) {
      problems.push(
        `${tool.file}:${tool.line}: tool ${tool.name} is already registered at ${first.file}:${first.line}`,
      )
    } else {
      seen.set(tool.name, tool)
    }
  }

  return { problems, tools }
}
