/**
 * Finds the HTTP routes the backend registers by reading its source with the TypeScript compiler,
 * starting from the `express()` app in `api.ts` and following every mount down to the routers'
 * `get`/`post`/... registrations. Express 5 forgets mount prefixes at runtime, so the prefixes
 * have to come from the source.
 */
import * as path from 'node:path'
import ts from 'typescript'

export interface DiscoveredRoute {
  method: string
  path: string
  file: string
  line: number
}

/** A router that no `use()` reaches statically, mounted at `prefix` by hand. */
export interface ManualMount {
  /** Relative to the backend's `src`. */
  file: string
  /** The exported function that creates and returns the router. */
  factory: string
  prefix: string
}

export interface DiscoveryOptions {
  manualMounts?: readonly ManualMount[]
  /** Defaults to the `tsconfig.json` next to the source directory. */
  tsconfigPath?: string
}

export interface Discovery {
  routes: DiscoveredRoute[]
  /** The full prefix of every router, `/` where it has none. */
  mounts: string[]
  problems: string[]
}

const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all'])
const ROUTER_CALLS = new Set([...ROUTE_METHODS, 'use', 'route'])
const ROUTER_TYPE_NAMES = new Set(['Express', 'Router', 'Application'])
const EXPRESS_MODULES = new Set(['express', 'express-serve-static-core'])
const UNSUPPORTED_PATH_SYNTAX = /[*{}()[\]?+!]/

interface Registration {
  method: string
  path: string
  file: string
  line: number
  /** A RegExp path, kept as its source text: it matches nothing in the spec. */
  pattern: boolean
}

interface Edge {
  prefix: string
  child: string
}

type Callee =
  | { kind: 'function'; fn: ts.FunctionLikeDeclaration }
  | { kind: 'external' }
  | { kind: 'unresolved' }

export const normalizePath = (p: string): string => {
  const collapsed = p.replaceAll(/\/{2,}/g, '/')
  if (collapsed === '' || collapsed === '/') return '/'
  return collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed
}

const joinPath = (prefix: string, p: string) => normalizePath(`${prefix}/${p}`)

const strip = (expr: ts.Expression): ts.Expression => {
  let e = expr
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isTypeAssertionExpression(e)
  ) {
    e = e.expression
  }
  return e
}

const isFunctionLike = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node)

const functionOf = (decl: ts.Node | undefined): ts.FunctionLikeDeclaration | undefined => {
  if (!decl) return undefined
  if (isFunctionLike(decl)) return decl
  if (ts.isVariableDeclaration(decl) && decl.initializer) {
    const init = strip(decl.initializer)
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init
  }
  return undefined
}

const importDeclarationOf = (decl: ts.Node | undefined): ts.ImportDeclaration | undefined => {
  let node = decl
  while (node && !ts.isSourceFile(node)) {
    if (ts.isImportDeclaration(node)) return node
    node = node.parent
  }
  return undefined
}

const moduleNameOf = (imp: ts.ImportDeclaration) =>
  ts.isStringLiteral(imp.moduleSpecifier) ? imp.moduleSpecifier.text : ''

const isRelativeModule = (name: string) => name.startsWith('./') || name.startsWith('../')

const isAnalysedFile = (srcDir: string, fileName: string) => {
  const rel = path.relative(srcDir, fileName)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false
  if (!fileName.endsWith('.ts') || fileName.endsWith('.d.ts') || fileName.endsWith('.test.ts')) return false
  return !rel.startsWith(`test${path.sep}`)
}

const createProgram = (srcDir: string, tsconfigPath: string) => {
  const read = ts.readConfigFile(tsconfigPath, (f) => ts.sys.readFile(f))
  if (read.error) {
    throw new Error(
      `Cannot read ${tsconfigPath}: ${ts.flattenDiagnosticMessageText(read.error.messageText, '\n')}`,
    )
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(tsconfigPath))
  const rootNames = parsed.fileNames.filter((f) => f.endsWith('.d.ts') || isAnalysedFile(srcDir, f))
  // The analysis needs symbols and types, not a clean compile, so the newest lib this compiler has
  // stands in for whatever the backend targets.
  return ts.createProgram({
    options: { ...parsed.options, lib: ['lib.esnext.d.ts'], noEmit: true },
    rootNames,
  })
}

const forEachDescendant = (node: ts.Node, visit: (n: ts.Node) => void) => {
  const walk = (n: ts.Node) => {
    visit(n)
    ts.forEachChild(n, walk)
  }
  ts.forEachChild(node, walk)
}

const returnExpressions = (fn: ts.FunctionLikeDeclaration): ts.Expression[] => {
  if (!fn.body) return []
  if (!ts.isBlock(fn.body)) return [fn.body]
  const found: ts.Expression[] = []
  const walk = (n: ts.Node) => {
    if (isFunctionLike(n)) return
    if (ts.isReturnStatement(n) && n.expression) found.push(n.expression)
    ts.forEachChild(n, walk)
  }
  ts.forEachChild(fn.body, walk)
  return found
}

const createAnalysis = (program: ts.Program, srcDir: string) => {
  const checker = program.getTypeChecker()
  const typedRouterFile = path.join(srcDir, 'typed-router.ts')
  const files = program.getSourceFiles().filter((sf) => isAnalysedFile(srcDir, sf.fileName))

  const registrations = new Map<string, Registration[]>()
  const edges = new Map<string, Edge[]>()
  const creations = new Map<string, string>()
  const paramKeyWhere = new Map<string, string>()
  const roots: string[] = []
  const problems: string[] = []

  const where = (node: ts.Node) => {
    const sf = node.getSourceFile()
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart())
    return `${path.relative(srcDir, sf.fileName)}:${line + 1}`
  }
  const isBackendNode = (node: ts.Node) => {
    const sf = node.getSourceFile()
    return !sf.isDeclarationFile && !path.relative(srcDir, sf.fileName).startsWith('..')
  }
  const nodeKey = (node: ts.Node) => `node:${node.getSourceFile().fileName}:${node.getStart()}`
  const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
    map.set(key, [...(map.get(key) ?? []), value])
  }

  const expressFiles = new Set<string>()
  for (const sf of files) {
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt) || !EXPRESS_MODULES.has(moduleNameOf(stmt))) continue
      const moduleSymbol = checker.getSymbolAtLocation(stmt.moduleSpecifier)
      for (const d of moduleSymbol?.declarations ?? []) expressFiles.add(d.getSourceFile().fileName)
    }
  }

  const rawSymbol = (id: ts.Node) => {
    const parent = id.parent
    if (parent && ts.isShorthandPropertyAssignment(parent) && parent.name === id) {
      return checker.getShorthandAssignmentValueSymbol(parent)
    }
    return checker.getSymbolAtLocation(id)
  }
  const targetSymbol = (symbol: ts.Symbol | undefined) =>
    symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  const declarationOf = (symbol: ts.Symbol | undefined): ts.Declaration | undefined =>
    symbol?.valueDeclaration ?? symbol?.declarations?.[0]

  const isExpressImport = (id: ts.Node, exportName: string | 'default') => {
    const decl = declarationOf(rawSymbol(id))
    const imp = importDeclarationOf(decl)
    if (!decl || !imp || !EXPRESS_MODULES.has(moduleNameOf(imp))) return false
    if (exportName === 'default') return ts.isImportClause(decl) || ts.isNamespaceImport(decl)
    return ts.isImportSpecifier(decl) && (decl.propertyName ?? decl.name).text === exportName
  }

  const creationKind = (call: ts.CallExpression): 'app' | 'router' | undefined => {
    const callee = strip(call.expression)
    if (ts.isIdentifier(callee)) {
      if (isExpressImport(callee, 'default')) return 'app'
      if (isExpressImport(callee, 'Router')) return 'router'
      const decl = declarationOf(targetSymbol(rawSymbol(callee)))
      const name = decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) ? decl.name.text : ''
      return name === 'typedRouter' && decl?.getSourceFile().fileName === typedRouterFile
        ? 'router'
        : undefined
    }
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'Router') {
      return isExpressImport(callee.expression, 'default') ? 'router' : undefined
    }
    return undefined
  }

  const isRouterishType = (type: ts.Type, seen = new Set<ts.Type>()): boolean => {
    if (seen.has(type)) return false
    seen.add(type)
    const alias = type.aliasSymbol
    if (
      alias?.name === 'TypedRouter' &&
      alias.declarations?.some((d) => d.getSourceFile().fileName === typedRouterFile)
    ) {
      return true
    }
    if (type.isUnionOrIntersection()) return type.types.some((t) => isRouterishType(t, seen))
    const symbol = type.getSymbol()
    if (
      symbol &&
      ROUTER_TYPE_NAMES.has(symbol.name) &&
      symbol.declarations?.some((d) => expressFiles.has(d.getSourceFile().fileName))
    ) {
      return true
    }
    return type.isClassOrInterface() && checker.getBaseTypes(type).some((t) => isRouterishType(t, seen))
  }

  const resolveCallee = (call: ts.CallExpression): Callee => {
    const callee = strip(call.expression)
    const id = ts.isPropertyAccessExpression(callee) ? callee.name : callee
    const raw = rawSymbol(id)
    const decl = declarationOf(targetSymbol(raw))
    if (!decl) {
      const imp = importDeclarationOf(declarationOf(raw))
      return imp && !isRelativeModule(moduleNameOf(imp)) ? { kind: 'external' } : { kind: 'unresolved' }
    }
    if (!isBackendNode(decl)) return { kind: 'external' }
    const fn = functionOf(decl)
    return fn ? { fn, kind: 'function' } : { kind: 'unresolved' }
  }

  const paramKey = (param: ts.ParameterDeclaration, prop?: string) => {
    const fn = param.parent
    const key = `param:${nodeKey(fn)}:${fn.parameters.indexOf(param)}:${prop ?? ''}`
    paramKeyWhere.set(key, `${where(param)}${prop ? ` (${prop})` : ''}`)
    return key
  }

  const declarationKeys = new Map<ts.Node, string[]>()
  const returnedKeys = new Map<ts.Node, string[]>()

  const declarationRouterKeys = (decl: ts.Declaration): string[] => {
    if (ts.isVariableDeclaration(decl)) return decl.initializer ? routerValue(decl.initializer) : []
    if (ts.isParameter(decl)) {
      return isRouterishType(checker.getTypeAtLocation(decl.name)) ? [paramKey(decl)] : []
    }
    if (
      ts.isBindingElement(decl) &&
      ts.isObjectBindingPattern(decl.parent) &&
      ts.isParameter(decl.parent.parent)
    ) {
      const prop = (decl.propertyName ?? decl.name).getText()
      return isRouterishType(checker.getTypeAtLocation(decl.name)) ? [paramKey(decl.parent.parent, prop)] : []
    }
    return []
  }

  const identifierRouterKeys = (id: ts.Identifier): string[] => {
    const decl = declarationOf(targetSymbol(rawSymbol(id)))
    if (!decl) return []
    const cached = declarationKeys.get(decl)
    if (cached) return cached
    declarationKeys.set(decl, [])
    const keys = declarationRouterKeys(decl)
    declarationKeys.set(decl, keys)
    return keys
  }

  const returnedRouterKeys = (fn: ts.FunctionLikeDeclaration): string[] => {
    const cached = returnedKeys.get(fn)
    if (cached) return cached
    returnedKeys.set(fn, [])
    const keys = returnExpressions(fn).flatMap((e) => routerValue(e))
    returnedKeys.set(fn, keys)
    return keys
  }

  const callRouterKeys = (call: ts.CallExpression): string[] => {
    if (creationKind(call)) return [nodeKey(call)]
    const callee = strip(call.expression)
    if (ts.isPropertyAccessExpression(callee) && ROUTER_CALLS.has(callee.name.text)) {
      const chained = routerValue(callee.expression)
      if (chained.length > 0) return chained
    }
    const resolved = resolveCallee(call)
    return resolved.kind === 'function' ? returnedRouterKeys(resolved.fn) : []
  }

  function routerValue(expr: ts.Expression): string[] {
    const e = strip(expr)
    if (ts.isCallExpression(e)) return callRouterKeys(e)
    if (ts.isIdentifier(e)) return identifierRouterKeys(e)
    if (ts.isConditionalExpression(e)) return [...routerValue(e.whenTrue), ...routerValue(e.whenFalse)]
    return []
  }

  const staticString = (expr: ts.Expression): string | undefined => {
    const e = strip(expr)
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text
    if (!ts.isIdentifier(e)) return undefined
    const decl = declarationOf(targetSymbol(rawSymbol(e)))
    const isConst =
      decl &&
      ts.isVariableDeclaration(decl) &&
      ts.isVariableDeclarationList(decl.parent) &&
      decl.parent.flags & ts.NodeFlags.Const
    return isConst && decl.initializer ? staticString(decl.initializer) : undefined
  }

  const callSitesOf = (fn: ts.FunctionLikeDeclaration): ts.CallExpression[] => {
    const name = ts.isVariableDeclaration(fn.parent) ? fn.parent.name : fn.name
    const symbol = name && checker.getSymbolAtLocation(name)
    if (!symbol) return []
    const calls: ts.CallExpression[] = []
    forEachDescendant(fn.getSourceFile(), (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && rawSymbol(n.expression) === symbol) {
        calls.push(n)
      }
    })
    return calls
  }

  // A local helper that registers a route at a path it takes as a parameter, or builds around one
  // (`/auth/${name}/connect`), called with literals or by another such helper.
  const parameterPaths = (
    expr: ts.Expression,
    seen: ReadonlySet<ts.Node> = new Set(),
  ): string[] | undefined => {
    const e = strip(expr)
    const fixed = staticString(e)
    if (fixed !== undefined) return [fixed]
    if (ts.isTemplateExpression(e)) {
      const [span, ...others] = e.templateSpans
      if (!span || others.length > 0) return undefined
      return parameterPaths(span.expression, seen)?.map((p) => e.head.text + p + span.literal.text)
    }
    const decl = ts.isIdentifier(e) ? declarationOf(targetSymbol(rawSymbol(e))) : undefined
    if (!decl || seen.has(decl) || !ts.isParameter(decl) || !isFunctionLike(decl.parent)) return undefined
    const index = decl.parent.parameters.indexOf(decl)
    const inner = new Set([...seen, decl])
    const paths = callSitesOf(decl.parent).map((c) =>
      c.arguments[index] ? parameterPaths(c.arguments[index], inner) : undefined,
    )
    return paths.length > 0 && paths.every((p) => p !== undefined) ? paths.flat() : undefined
  }

  const pathsOf = (expr: ts.Expression): string[] | undefined => {
    const e = strip(expr)
    if (!ts.isArrayLiteralExpression(e)) {
      const single = staticString(e)
      return single === undefined ? undefined : [single]
    }
    const all = e.elements.map((el) => staticString(el))
    return all.every((p) => p !== undefined) ? (all as string[]) : undefined
  }

  const locationOf = (node: ts.Node) => {
    const [file, line] = where(node).split(':')
    return { file, line: Number(line) }
  }

  const register = (keys: string[], method: string, call: ts.CallExpression) => {
    if (call.arguments.length < 2) return
    const pathArg = strip(call.arguments[0])
    const isPattern = ts.isRegularExpressionLiteral(pathArg)
    const paths = isPattern ? [pathArg.text] : (pathsOf(pathArg) ?? parameterPaths(pathArg))
    if (!paths) {
      problems.push(`${where(call)}: ${method}() with a path that is not a string literal`)
      return
    }
    const { file, line } = locationOf(call)
    for (const p of paths) {
      if (UNSUPPORTED_PATH_SYNTAX.test(p) && !isPattern) {
        problems.push(`${where(call)}: ${method}('${p}') uses path syntax the coverage check does not read`)
        continue
      }
      const registration = { file, line, method: method.toUpperCase(), path: p, pattern: isPattern }
      for (const key of keys) push(registrations, key, registration)
    }
  }

  const mountedKeys = (child: ts.Expression): string[] => {
    const e = strip(child)
    if (ts.isIdentifier(e)) return identifierRouterKeys(e)
    if (!ts.isCallExpression(e)) return []
    if (creationKind(e)) return [nodeKey(e)]
    const resolved = resolveCallee(e)
    if (resolved.kind === 'unresolved') {
      problems.push(`${where(e)}: cannot resolve ${e.expression.getText()}, mounted with use()`)
      return []
    }
    return resolved.kind === 'function' ? returnedRouterKeys(resolved.fn) : []
  }

  const mount = (keys: string[], call: ts.CallExpression) => {
    const [first, ...rest] = call.arguments
    if (!first) return
    const prefixes = ts.isRegularExpressionLiteral(strip(first)) ? [] : pathsOf(first)
    const isPatternPrefix =
      ts.isArrayLiteralExpression(strip(first)) || ts.isRegularExpressionLiteral(strip(first))
    const prefix = prefixes && !isPatternPrefix ? prefixes[0] : ''
    if (!prefixes && checker.getTypeAtLocation(first).flags & ts.TypeFlags.StringLike) {
      problems.push(`${where(call)}: use() with a prefix that is not a string literal`)
      return
    }
    for (const child of prefixes ? rest : call.arguments) {
      const childKeys = mountedKeys(child)
      if (childKeys.length > 0 && isPatternPrefix) {
        problems.push(`${where(call)}: a router mounted under an array or RegExp of prefixes`)
        continue
      }
      for (const key of keys) {
        for (const childKey of childKeys) push(edges, key, { child: childKey, prefix })
      }
    }
  }

  const routerCall = (call: ts.CallExpression, name: string, keys: string[]) => {
    if (ROUTE_METHODS.has(name) && call.arguments.length < 2) return
    if (keys.length === 0) {
      problems.push(`${where(call)}: ${name}() on a router that cannot be traced to where it is created`)
    } else if (name === 'route') {
      problems.push(`${where(call)}: route() chains are not read by the coverage check`)
    } else if (name === 'use') {
      mount(keys, call)
    } else {
      register(keys, name, call)
    }
  }

  // `router[method](...)`: the method names are whatever string literals the key's type allows.
  const computedMethods = (key: ts.Expression): string[] | undefined => {
    const type = checker.getTypeAtLocation(key)
    const parts = type.isUnion() ? type.types : [type]
    const names = parts.map((t) => (t.isStringLiteral() ? t.value : undefined))
    return names.every((n) => n !== undefined) ? (names as string[]) : undefined
  }

  const routerMethodCall = (call: ts.CallExpression): boolean => {
    const callee = strip(call.expression)
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return false
    if (ts.isPropertyAccessExpression(callee) && !ROUTER_CALLS.has(callee.name.text)) return false
    if (!isRouterishType(checker.getTypeAtLocation(callee.expression))) return false
    const names = ts.isPropertyAccessExpression(callee)
      ? [callee.name.text]
      : computedMethods(callee.argumentExpression)
    if (!names) {
      problems.push(`${where(call)}: a router method picked by a value that is not a string literal`)
      return true
    }
    const keys = routerValue(callee.expression)
    for (const name of names.filter((n) => ROUTER_CALLS.has(n))) routerCall(call, name, keys)
    return true
  }

  const bindParameter = (
    call: ts.CallExpression,
    index: number,
    prop: string | undefined,
    keys: string[],
  ) => {
    const resolved = resolveCallee(call)
    if (resolved.kind === 'external') return
    const param = resolved.kind === 'function' ? resolved.fn.parameters[index] : undefined
    const element =
      prop && param && ts.isObjectBindingPattern(param.name)
        ? param.name.elements.find((el) => (el.propertyName ?? el.name).getText() === prop)
        : undefined
    if (!param || (prop && !element)) {
      problems.push(
        `${where(call)}: a router is passed to ${call.expression.getText()}, which cannot be followed`,
      )
      return
    }
    const target = paramKey(param, prop)
    for (const key of keys) push(edges, key, { child: target, prefix: '' })
  }

  const routerArgument = (expr: ts.Expression) => {
    const e = strip(expr)
    return ts.isIdentifier(e) ? identifierRouterKeys(e) : []
  }

  const helperCall = (call: ts.CallExpression) => {
    call.arguments.forEach((arg, index) => {
      const e = strip(arg)
      if (!ts.isObjectLiteralExpression(e)) {
        const keys = routerArgument(e)
        if (keys.length > 0) bindParameter(call, index, undefined, keys)
        return
      }
      for (const prop of e.properties) {
        if (!ts.isShorthandPropertyAssignment(prop) && !ts.isPropertyAssignment(prop)) continue
        const value = ts.isShorthandPropertyAssignment(prop) ? prop.name : prop.initializer
        const keys = routerArgument(value)
        if (keys.length > 0) bindParameter(call, index, prop.name.getText(), keys)
      }
    })
  }

  const visitCall = (call: ts.CallExpression) => {
    const kind = creationKind(call)
    const sf = call.getSourceFile()
    if (kind && sf.fileName !== typedRouterFile) {
      creations.set(nodeKey(call), where(call))
      if (kind === 'app' && sf.fileName === path.join(srcDir, 'api.ts')) roots.push(nodeKey(call))
    }
    if (!routerMethodCall(call)) helperCall(call)
  }

  for (const sf of files) {
    forEachDescendant(sf, (n) => {
      if (ts.isCallExpression(n)) visitCall(n)
    })
  }

  const manualEdges = (mounts: readonly ManualMount[]): Edge[] =>
    mounts.flatMap((m) => {
      const sf = program.getSourceFile(path.join(srcDir, m.file))
      const fileSymbol = sf && checker.getSymbolAtLocation(sf)
      const exported = fileSymbol && checker.getExportsOfModule(fileSymbol).find((s) => s.name === m.factory)
      const fn = functionOf(declarationOf(exported))
      const keys = fn ? returnedRouterKeys(fn) : []
      if (keys.length === 0) problems.push(`manual mount: ${m.file} exports no router factory ${m.factory}`)
      return keys.map((child) => ({ child, prefix: m.prefix }))
    })

  return { creations, edges, manualEdges, paramKeyWhere, problems, registrations, roots }
}

export const discoverBackendRoutes = (backendSrcDir: string, options: DiscoveryOptions = {}): Discovery => {
  const srcDir = path.resolve(backendSrcDir)
  const program = createProgram(srcDir, options.tsconfigPath ?? path.join(srcDir, '..', 'tsconfig.json'))
  const analysis = createAnalysis(program, srcDir)
  const { creations, edges, paramKeyWhere, problems, registrations, roots } = analysis

  if (roots.length === 0) problems.push('api.ts: no express() app found')
  const rootEdges = analysis.manualEdges(options.manualMounts ?? [])

  const reached = new Set<string>()
  const routes = new Map<string, DiscoveredRoute>()
  const mounts = new Set<string>()
  const visit = (key: string, prefix: string, stack: ReadonlySet<string>) => {
    if (stack.has(key)) return
    reached.add(key)
    mounts.add(normalizePath(prefix))
    for (const { pattern, ...reg } of registrations.get(key) ?? []) {
      const route = {
        ...reg,
        path: pattern ? `${prefix === '/' ? '' : prefix}${reg.path}` : joinPath(prefix, reg.path),
      }
      const id = `${route.method} ${route.path}`
      if (!routes.has(id)) routes.set(id, route)
    }
    const inner = new Set([...stack, key])
    for (const edge of edges.get(key) ?? []) visit(edge.child, joinPath(prefix, edge.prefix), inner)
  }
  for (const root of roots) {
    visit(root, '', new Set())
    for (const edge of rootEdges) visit(edge.child, joinPath('', edge.prefix), new Set([root]))
  }

  for (const [key, at] of creations) {
    if (reached.has(key)) continue
    problems.push(`${at}: a router no use() reaches (mount it, or add it to MANUAL_MOUNTS)`)
  }
  for (const key of registrations.keys()) {
    if (key.startsWith('param:') && !reached.has(key)) {
      problems.push(
        `${paramKeyWhere.get(key)}: routes registered on a parameter no mounted router is passed to`,
      )
    }
  }

  const sorted = [...routes.values()].sort((a, b) =>
    a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path),
  )
  return { mounts: [...mounts].sort(), problems, routes: sorted }
}
