/**
 * Finds the spec operations the web UI and the native Android code call, by reading their source.
 * The web is read with the TypeScript compiler, following every URL built on `API_URL` to the call
 * that sends it. Android has no compiler here, so its Kotlin is read by a strict lexical scanner.
 * `endpoint-consumers.json` holds the result, since generating the spec never reads `apps/*`.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

import { openApiDocument } from './openapi-document.ts'
import { CONSUMERS_FILE, readConsumerOperations } from './openapi-paths/consumers.ts'
import { specEntries } from './route-coverage.ts'

const here = path.dirname(fileURLToPath(import.meta.url))

export const REPO_ROOT = path.resolve(here, '../../..')
export { CONSUMERS_FILE, readConsumerOperations }

export interface Consumers {
  android: string[]
  web: string[]
}

/** One URL sent by a client: the path has `{}` where the client substitutes a value. */
export interface Call {
  file: string
  line: number
  method: string
  path: string
}

export interface Problem {
  file: string
  line: number
  message: string
}

export interface Scan {
  calls: Call[]
  problems: Problem[]
}

/** A call site the scanner can't resolve statically, with the operations it reaches by hand. */
export interface ManualCall {
  /** Relative to the repository root. */
  file: string
  /** Without a line, the entry covers every problem in the file. */
  line?: number
  operations: readonly string[]
  reason: string
}

export const MANUAL_WEB_CALLS: readonly ManualCall[] = [
  {
    file: 'apps/web/src/state/api/profile.ts',
    line: 14,
    operations: ['GET /u/{username}/avatar.png'],
    reason: 'buildAvatarUrl resolves the avatar path against API_URL’s origin; an <img src>',
  },
  {
    file: 'apps/web/src/state/api/social.ts',
    line: 123,
    operations: ['GET /public/{username}/articles.atom'],
    reason: 'buildArticlesAtomUrl appends the feed path to API_URL; a subscribe link',
  },
  {
    file: 'apps/web/src/state/api/social.ts',
    line: 134,
    operations: ['GET /public/official-feed.atom'],
    reason: 'buildOfficialFeedAtomUrl appends the feed path to API_URL; a subscribe link',
  },
  {
    file: 'apps/web/src/state/api/social.ts',
    line: 149,
    operations: ['GET /public/tags/{tag}.atom'],
    reason: 'buildPublicTagAtomUrl appends the feed path to API_URL; a subscribe link',
  },
  {
    file: 'apps/web/src/pages/Feed/FeedPostCard.tsx',
    line: 68,
    operations: [
      'GET /public/{username}/feed/{postId}/chart.png',
      'GET /public/{username}/feed/{postId}/route.png',
      'GET /public/{username}/feed/{postId}/standings.png',
      'GET /public/{username}/feed/{postId}/trend.png',
    ],
    reason: 'mediaUrls keeps each image URL in a property of the object it returns; <img src>',
  },
  {
    file: 'apps/web/src/components/ActivityWatchInstall.tsx',
    line: 30,
    operations: [],
    reason: 'The API base goes into an installer command the user runs; the web UI calls nothing with it',
  },
  {
    file: 'apps/web/src/components/OfflineNotice.tsx',
    line: 10,
    operations: [],
    reason: 'Names the server that can’t be reached; the web UI calls nothing with it',
  },
  {
    file: 'apps/web/src/pages/DataSources/AurbodaSource.tsx',
    line: 185,
    operations: [],
    reason: 'Shows the MCP endpoint’s address for the user to copy; the web UI calls nothing with it',
  },
  {
    file: 'apps/web/src/pages/DataSources/HealthBridgeSource.tsx',
    line: 110,
    operations: [],
    reason:
      'The API base goes into a Health Bridge pairing as the address the iPhone uploads to; the web UI calls nothing with it',
  },
  {
    file: 'apps/web/src/pages/DataSources/LastFmSource.tsx',
    operations: [],
    reason:
      'Shows the scrobble receivers’ addresses for the user to copy into a scrobbler app; the web UI calls nothing with them',
  },
]

export const MANUAL_ANDROID_CALLS: readonly ManualCall[] = []

const PLACEHOLDER = '{}'

const splitKey = (key: string): [string, string] => {
  const space = key.indexOf(' ')
  return [key.slice(0, space), key.slice(space + 1)]
}

/** Collapses `//`, cuts the query string and strips a trailing slash. */
export const cleanPath = (p: string): string => {
  const query = p.indexOf('?')
  const cut = (query < 0 ? p : p.slice(0, query)).replaceAll(/\/{2,}/g, '/')
  if (cut === '' || cut === '/') return '/'
  return cut.endsWith('/') ? cut.slice(0, -1) : cut
}

const segmentsOf = (p: string) => cleanPath(p).split('/').slice(1)

const specSegment = (segment: string) => segment.replaceAll(/\{[^}]*\}/g, PLACEHOLDER)

const escapeRegExp = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** How a call's segment fills a spec segment: 0 exactly, 1 by a literal value in a parameter. */
const segmentFit = (ours: string, theirs: string): number | undefined => {
  const spec = specSegment(theirs)
  if (ours === spec) return 0
  if (ours.includes(PLACEHOLDER) || !spec.includes(PLACEHOLDER)) return undefined
  const pattern = new RegExp(`^${spec.split(PLACEHOLDER).map(escapeRegExp).join('[^/]+')}$`)
  return pattern.test(ours) ? 1 : undefined
}

const pathFit = (ours: string[], theirs: string[]): number | undefined => {
  if (ours.length !== theirs.length) return undefined
  let total = 0
  for (const [i, segment] of ours.entries()) {
    const fit = segmentFit(segment, theirs[i] ?? '')
    if (fit === undefined) return undefined
    total += fit
  }
  return total
}

/**
 * The spec operations a call reaches. A `{}` fills only a `{param}` segment. A literal segment may
 * fill a parameter too, but an operation that matches it literally is the one Express routes to.
 */
export const matchOperations = (method: string, callPath: string, keys: readonly string[]): string[] => {
  const ours = segmentsOf(callPath)
  let best: string[] = []
  let bestFit = Number.POSITIVE_INFINITY
  for (const key of keys) {
    const [keyMethod, keyPath] = splitKey(key)
    if (keyMethod !== method) continue
    const fit = pathFit(ours, segmentsOf(keyPath))
    if (fit === undefined || fit > bestFit) continue
    if (fit < bestFit) best = []
    bestFit = fit
    best.push(key)
  }
  return best
}

export const formatProblem = (p: Problem) => `${p.file}:${p.line}: ${p.message}`

const covers = (entry: ManualCall, p: Problem) =>
  entry.file === p.file && (entry.line === undefined || entry.line === p.line)

export interface Resolved {
  operations: string[]
  problems: string[]
}

/** Matches calls to operations, settles problems by the manual entries, and reports what's left. */
export const resolveCalls = (
  scan: Scan,
  keys: readonly string[],
  manual: readonly ManualCall[],
): Resolved => {
  const operations = new Set<string>()
  const problems: Problem[] = [...scan.problems]
  for (const call of scan.calls) {
    const matched = matchOperations(call.method, call.path, keys)
    if (matched.length === 0) {
      problems.push({ ...call, message: `${call.method} ${call.path} matches no operation in the spec` })
    }
    for (const key of matched) operations.add(key)
  }
  const known = new Set(keys)
  const left: string[] = []
  for (const problem of problems) {
    if (!manual.some((entry) => covers(entry, problem))) left.push(formatProblem(problem))
  }
  for (const entry of manual) {
    const where = `${entry.file}${entry.line === undefined ? '' : `:${entry.line}`}`
    if (!problems.some((p) => covers(entry, p))) {
      left.push(`${where}: the manual entry covers no unresolved call site; remove or move it`)
    }
    for (const key of entry.operations) {
      if (known.has(key)) operations.add(key)
      else left.push(`${where}: the manual entry names ${key}, which is not in the spec`)
    }
  }
  return { operations: [...operations].sort(), problems: left }
}

const API_URL = 'API_URL'
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete'])
const MAX_PATHS = 64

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

const isWrapper = (node: ts.Node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isAwaitExpression(node)

const forEachDescendant = (node: ts.Node, visit: (n: ts.Node) => void) => {
  const walk = (n: ts.Node) => {
    visit(n)
    ts.forEachChild(n, walk)
  }
  ts.forEachChild(node, walk)
}

/** An identifier that names something rather than refers to it. */
const isDeclarationName = (id: ts.Identifier) => {
  const p = id.parent
  if (ts.isPropertyAccessExpression(p)) return p.name === id
  if (ts.isQualifiedName(p)) return p.right === id
  if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isImportClause(p)) return true
  if (ts.isNamespaceImport(p) || ts.isPropertySignature(p) || ts.isPropertyAssignment(p)) return p.name === id
  if (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p)) return p.name === id
  if (ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) return p.name === id
  return false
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

const enclosingFunction = (node: ts.Node): ts.FunctionLikeDeclaration | undefined => {
  let n = node.parent
  while (n && !ts.isSourceFile(n)) {
    if (isFunctionLike(n)) return n
    n = n.parent
  }
  return undefined
}

/** The name a function is called by: its own, or the variable it is assigned to. */
const functionName = (fn: ts.FunctionLikeDeclaration): ts.Identifier | undefined => {
  if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name && ts.isIdentifier(fn.name)) {
    return fn.name
  }
  let p = fn.parent
  while (isWrapper(p)) p = p.parent
  return ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? p.name : undefined
}

const lineOf = (node: ts.Node) => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1

const literalValues = (type: ts.Type): string[] | undefined => {
  const members = type.isUnion() ? type.types : [type]
  const values: string[] = []
  for (const member of members) {
    if (member.isStringLiteral()) values.push(member.value)
    else if (member.isNumberLiteral()) values.push(String(member.value))
    else return undefined
  }
  return values
}

const cross = (heads: string[], tails: string[]) => heads.flatMap((h) => tails.map((t) => h + t))

export const isWebSource = (fileName: string) =>
  /\.(ts|tsx)$/.test(fileName) && !fileName.endsWith('.d.ts') && !/\.(test|spec)\.tsx?$/.test(fileName)

/**
 * Every URL the program's sources build on `API_URL`, followed to the HTTP call that sends it.
 * `relative` turns a source file name into the path problems are reported under.
 */
export const scanWebProgram = (
  program: ts.Program,
  include: (fileName: string) => boolean,
  relative: (fileName: string) => string,
): Scan => {
  const checker = program.getTypeChecker()
  const byName = new Map<string, ts.Identifier[]>()
  for (const sf of program.getSourceFiles()) {
    if (!include(sf.fileName)) continue
    forEachDescendant(sf, (n) => {
      if (!ts.isIdentifier(n)) return
      const list = byName.get(n.text)
      if (list) list.push(n)
      else byName.set(n.text, [n])
    })
  }

  const calls: Call[] = []
  const problems: Problem[] = []
  const where = (node: ts.Node) => ({ file: relative(node.getSourceFile().fileName), line: lineOf(node) })
  const problem = (node: ts.Node, message: string) => problems.push({ ...where(node), message })

  const resolveSymbol = (s: ts.Symbol | undefined) =>
    s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s

  const symbolOf = (id: ts.Identifier) =>
    resolveSymbol(
      ts.isShorthandPropertyAssignment(id.parent)
        ? checker.getShorthandAssignmentValueSymbol(id.parent)
        : checker.getSymbolAtLocation(id),
    )

  const referencesOf = (name: ts.Identifier): ts.Identifier[] => {
    const symbol = symbolOf(name)
    if (!symbol) return []
    return (byName.get(name.text) ?? []).filter((id) => !isDeclarationName(id) && symbolOf(id) === symbol)
  }

  const constInitializer = (id: ts.Identifier): ts.Expression | undefined => {
    const decl = symbolOf(id)?.valueDeclaration
    return decl && ts.isVariableDeclaration(decl) && decl.initializer ? strip(decl.initializer) : undefined
  }

  const objectValues = (expr: ts.Expression): string[] | undefined => {
    if (!ts.isElementAccessExpression(expr) || !ts.isIdentifier(expr.expression)) return undefined
    const init = constInitializer(expr.expression)
    if (!init || !ts.isObjectLiteralExpression(init)) return undefined
    const values: string[] = []
    for (const prop of init.properties) {
      if (!ts.isPropertyAssignment(prop) || !ts.isStringLiteralLike(prop.initializer)) return undefined
      values.push(prop.initializer.text)
    }
    return values
  }

  /**
   * What a `${…}` substitution can hold: its literal values when the types say, the branches of a
   * conditional, a nested template with its own substitutions as `{}` (so a `?` in it still cuts
   * the query string), else `{}`.
   */
  const substitutionValues = (expr: ts.Expression): string[] => {
    const e = strip(expr)
    const type = checker.getTypeAtLocation(e)
    const literal = literalValues(checker.getBaseConstraintOfType(type) ?? type) ?? objectValues(e)
    if (literal) return literal
    if (ts.isConditionalExpression(e)) {
      return [...substitutionValues(e.whenTrue), ...substitutionValues(e.whenFalse)]
    }
    if (ts.isTemplateExpression(e)) {
      return [e.head.text + e.templateSpans.map((s) => PLACEHOLDER + s.literal.text).join('')]
    }
    return [PLACEHOLDER]
  }

  const methodValues = (expr: ts.Expression): string[] | undefined =>
    literalValues(checker.getTypeAtLocation(expr))?.map((m) => m.toUpperCase())

  /** The methods a `fetch` init or axios config object sends with, GET when it names none. */
  const orGet = (methods: string[] | null | undefined) => (methods === null ? ['GET'] : methods)

  /**
   * The methods a `fetch` init or axios config sends with: `null` when it names none, `undefined`
   * when the scanner can't tell.
   */
  const namedMethods = (expr: ts.Expression, depth: number): string[] | null | undefined => {
    const e = strip(expr)
    if (depth > 5) return undefined
    if (ts.isIdentifier(e)) {
      const init = constInitializer(e)
      return init ? namedMethods(init, depth + 1) : undefined
    }
    if (ts.isConditionalExpression(e)) {
      const whenTrue = orGet(namedMethods(e.whenTrue, depth + 1))
      const whenFalse = orGet(namedMethods(e.whenFalse, depth + 1))
      return whenTrue && whenFalse ? [...new Set([...whenTrue, ...whenFalse])] : undefined
    }
    return ts.isObjectLiteralExpression(e) ? namedMethodsOfObject(e, depth) : undefined
  }

  const namedMethodsOfObject = (
    e: ts.ObjectLiteralExpression,
    depth: number,
  ): string[] | null | undefined => {
    for (const prop of [...e.properties].reverse()) {
      if (ts.isPropertyAssignment(prop) && prop.name.getText() === 'method') {
        return methodValues(prop.initializer)
      }
      if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'method') {
        return methodValues(prop.name)
      }
      if (ts.isSpreadAssignment(prop)) {
        const spread = namedMethods(prop.expression, depth + 1)
        if (spread !== null) return spread
      }
    }
    return null
  }

  const methodsOfConfig = (expr: ts.Expression | undefined): string[] | undefined =>
    expr ? orGet(namedMethods(expr, 0)) : ['GET']

  // Per URL, so two URLs that flow through the same helper are both followed.
  const visited = new Set<ts.Node>()

  const record = (origin: ts.Node, methods: string[] | undefined, paths: string[], via: ts.Node) => {
    if (!methods || methods.length === 0) {
      problem(origin, `the method of the call at line ${lineOf(via)} can't be decided`)
      return
    }
    for (const method of methods) {
      for (const p of new Set(paths.map(cleanPath))) calls.push({ ...where(origin), method, path: p })
    }
  }

  /** The URL's paths once a template's remaining spans are appended to it. */
  const appendSpans = (paths: string[], spans: readonly ts.TemplateSpan[], from: number) => {
    let out = cross(paths, [spans[from]?.literal.text ?? ''])
    for (const span of spans.slice(from + 1)) {
      out = cross(cross(out, substitutionValues(span.expression)), [span.literal.text])
    }
    return out
  }

  const sinkOfCallee = (callee: ts.Expression): string[] | undefined => {
    if (ts.isIdentifier(callee)) {
      if (callee.text === 'open') return ['GET']
      return undefined
    }
    if (!ts.isPropertyAccessExpression(callee)) return undefined
    const name = callee.name.text
    const target = strip(callee.expression).getText()
    if (target === 'axios' && HTTP_METHODS.has(name)) return [name.toUpperCase()]
    if (target === 'navigator' && name === 'sendBeacon') return ['POST']
    if (target === 'window' && name === 'open') return ['GET']
    if (/(^|\.)location$/.test(target) && (name === 'assign' || name === 'replace')) return ['GET']
    return undefined
  }

  /** The URL passed as argument `index` of a call to a function this program declares. */
  const intoParameter = (call: ts.CallExpression, index: number, origin: ts.Node, paths: string[]) => {
    const callee = strip(call.expression)
    const nameNode = ts.isPropertyAccessExpression(callee) ? callee.name : callee
    const symbol = ts.isIdentifier(nameNode) ? symbolOf(nameNode) : undefined
    const fn = functionOf(symbol?.valueDeclaration ?? symbol?.declarations?.[0])
    const param = fn?.parameters[index]
    if (!fn?.body || !param || !ts.isIdentifier(param.name) || param.dotDotDotToken) {
      problem(origin, `the URL is passed to ${callee.getText()}, which the scanner can't follow`)
      return
    }
    const refs = referencesOf(param.name)
    if (refs.length === 0) problem(origin, `${callee.getText()} never uses the URL it is passed`)
    for (const ref of refs) trace(ref, paths, origin)
  }

  const intoCall = (
    call: ts.CallExpression | ts.NewExpression,
    node: ts.Node,
    origin: ts.Node,
    paths: string[],
  ) => {
    const index = call.arguments?.indexOf(node as ts.Expression) ?? -1
    const callee = strip(call.expression)
    if (ts.isNewExpression(call)) {
      if (ts.isIdentifier(callee) && callee.text === 'EventSource' && index === 0) {
        record(origin, ['GET'], paths, call)
      } else problem(origin, `the URL is passed to new ${callee.getText()}, which the scanner doesn't know`)
      return
    }
    if (ts.isIdentifier(callee) && callee.text === 'fetch' && index === 0) {
      record(origin, methodsOfConfig(call.arguments[1]), paths, call)
      return
    }
    const methods = sinkOfCallee(callee)
    if (methods && index === 0) {
      record(origin, methods, paths, call)
      return
    }
    intoParameter(call, index, origin, paths)
  }

  const intoProperty = (
    prop: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
    origin: ts.Node,
    paths: string[],
  ) => {
    const name = prop.name.getText()
    const object = prop.parent
    let target: ts.Node = object.parent
    while (isWrapper(target)) target = target.parent
    if (name === 'url' && ts.isCallExpression(target) && strip(target.expression).getText() === 'axios') {
      record(origin, methodsOfConfig(object), paths, target)
      return
    }
    if (name === 'href' || name === 'src') {
      record(origin, ['GET'], paths, prop)
      return
    }
    problem(origin, `the URL is stored in a property \`${name}\` the scanner doesn't follow`)
  }

  const intoReturn = (fn: ts.FunctionLikeDeclaration | undefined, origin: ts.Node, paths: string[]) => {
    const name = fn && functionName(fn)
    if (!name) {
      problem(origin, 'the URL is returned from a function the scanner can’t name')
      return
    }
    const refs = referencesOf(name)
    if (refs.length === 0) problem(origin, `${name.text} returns the URL but is never called`)
    for (const ref of refs) {
      const p = ref.parent
      if (ts.isCallExpression(p) && p.expression === ref) trace(p, paths, origin)
      else problem(ref, `${name.text} builds an API URL and is used other than by calling it`)
    }
  }

  const intoBinary = (bin: ts.BinaryExpression, node: ts.Node, origin: ts.Node, paths: string[]) => {
    const op = bin.operatorToken.kind
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
      trace(bin, paths, origin)
    } else if (op === ts.SyntaxKind.PlusToken && bin.left === node) {
      const right = strip(bin.right)
      const tail = ts.isStringLiteralLike(right) ? [right.text] : substitutionValues(right)
      trace(bin, cross(paths, tail), origin)
    } else if (
      op === ts.SyntaxKind.EqualsToken &&
      bin.right === node &&
      bin.left.getText().endsWith('.href')
    ) {
      record(origin, ['GET'], paths, bin)
    } else {
      problem(
        origin,
        `the URL is used in a \`${bin.operatorToken.getText()}\` expression the scanner doesn't follow`,
      )
    }
  }

  const intoTemplate = (span: ts.TemplateSpan, origin: ts.Node, paths: string[]) => {
    const template = span.parent
    const index = template.templateSpans.indexOf(span)
    if (index !== 0 || template.head.text !== '') {
      problem(origin, 'the URL is embedded in the middle of a longer string')
      return
    }
    const extended = appendSpans(paths, template.templateSpans, 0)
    if (extended.length > MAX_PATHS) {
      problem(origin, `the URL has more than ${MAX_PATHS} possible paths`)
      return
    }
    trace(template, extended, origin)
  }

  const intoDeclaration = (decl: ts.VariableDeclaration, origin: ts.Node, paths: string[]) => {
    if (!ts.isIdentifier(decl.name)) {
      problem(origin, 'the URL is destructured, which the scanner doesn’t follow')
      return
    }
    const refs = referencesOf(decl.name)
    if (refs.length === 0) problem(origin, `the URL is assigned to ${decl.name.text}, which is never used`)
    for (const ref of refs) trace(ref, paths, origin)
  }

  // oxlint-disable-next-line complexity -- one case per syntactic position a URL can flow through
  function trace(node: ts.Node, paths: string[], origin: ts.Node): void {
    if (visited.has(node)) return
    visited.add(node)
    const p = node.parent
    if (isWrapper(p)) return trace(p, paths, origin)
    if (ts.isConditionalExpression(p) && p.condition !== node) return trace(p, paths, origin)
    if (ts.isTemplateSpan(p)) return intoTemplate(p, origin, paths)
    if (ts.isBinaryExpression(p)) return intoBinary(p, node, origin, paths)
    if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
      if (p.expression !== node) return intoCall(p, node, origin, paths)
    }
    if (ts.isPropertyAssignment(p) && p.initializer === node) return intoProperty(p, origin, paths)
    if (ts.isShorthandPropertyAssignment(p)) return intoProperty(p, origin, paths)
    if (ts.isVariableDeclaration(p) && p.initializer === node) return intoDeclaration(p, origin, paths)
    if (ts.isReturnStatement(p)) return intoReturn(enclosingFunction(p), origin, paths)
    if (ts.isArrowFunction(p) && p.body === node) return intoReturn(p, origin, paths)
    if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) {
      const attr = p.parent.name.getText()
      if (attr === 'href' || attr === 'src') return record(origin, ['GET'], paths, p)
    }
    problem(origin, `can't tell how the URL is used at line ${lineOf(node)}`)
  }

  const startsUrl = (id: ts.Identifier) => {
    const p = id.parent
    if (ts.isTemplateSpan(p)) {
      return p.parent.templateSpans[0] === p && p.parent.head.text === ''
    }
    return ts.isBinaryExpression(p) && p.left === id && p.operatorToken.kind === ts.SyntaxKind.PlusToken
  }

  for (const id of byName.get(API_URL) ?? []) {
    if (isDeclarationName(id)) continue
    if (!startsUrl(id)) {
      problem(id, 'API_URL is used other than as the start of a URL')
      continue
    }
    visited.clear()
    trace(id, [''], id)
  }
  return { calls, problems }
}

/** A program over the web app as its own tsconfig describes it. */
export const createWebProgram = (webDir: string): ts.Program => {
  const tsconfigPath = path.join(webDir, 'tsconfig.json')
  const read = ts.readConfigFile(tsconfigPath, (f) => ts.sys.readFile(f))
  if (read.error) {
    throw new Error(
      `Cannot read ${tsconfigPath}: ${ts.flattenDiagnosticMessageText(read.error.messageText, '\n')}`,
    )
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, webDir)
  const src = path.join(webDir, 'src') + path.sep
  const rootNames = parsed.fileNames.filter(
    (f) => f.endsWith('.d.ts') || (f.startsWith(src) && isWebSource(f)),
  )
  return ts.createProgram({ options: { ...parsed.options, noEmit: true }, rootNames })
}

/** A program over in-memory sources, for tests. */
export const createInMemoryProgram = (sources: Record<string, string>): ts.Program => {
  const options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
  }
  const host = ts.createCompilerHost(options)
  const own = (f: string) => Object.hasOwn(sources, f)
  const getSourceFile = host.getSourceFile.bind(host)
  host.getSourceFile = (f, language, onError, create) =>
    own(f)
      ? ts.createSourceFile(f, sources[f] ?? '', language, true)
      : getSourceFile(f, language, onError, create)
  const fileExists = host.fileExists.bind(host)
  host.fileExists = (f) => own(f) || fileExists(f)
  const readFile = host.readFile.bind(host)
  host.readFile = (f) => (own(f) ? sources[f] : readFile(f))
  return ts.createProgram({ host, options, rootNames: Object.keys(sources) })
}

export const ANDROID_SRC = 'apps/android/app/src/main'
const ANDROID_PACKAGE = `${ANDROID_SRC}/java/net/aurboda`

/**
 * What the `$…` a URL string starts with means. `api` is the API base (`…/api`), `site` the
 * instance's root (so `/api/…` follows for an API call), and `other-host` is not Aurboda at all.
 */
export interface AndroidBase {
  /** Relative to the `net.aurboda` package directory; without one the base holds in every file. */
  file?: string
  prefix: string
  base: 'api' | 'site' | 'other-host'
  why: string
}

export const ANDROID_BASES: readonly AndroidBase[] = [
  { base: 'api', prefix: '$apiUrl', why: 'Always CredentialsManager.Credentials.apiUrl' },
  { base: 'api', prefix: '${apiUrl}', why: 'Always CredentialsManager.Credentials.apiUrl' },
  { base: 'api', prefix: '${credentials.apiUrl}', why: 'CredentialsManager.Credentials.apiUrl' },
  { base: 'api', file: 'DataApi.kt', prefix: '$serverUrl', why: 'Its callers pass the API base' },
  { base: 'api', file: 'DailyAggregateSync.kt', prefix: '$serverUrl', why: 'Its callers pass the API base' },
  { base: 'api', file: 'SyncUtils.kt', prefix: '$serverUrl', why: 'Its callers pass the API base' },
  {
    base: 'api',
    file: 'ChallengeApi.kt',
    prefix: "${apiBase.trimEnd('/')}",
    why: 'The API base of the challenge’s instance, from its /.well-known/aurboda',
  },
  {
    base: 'site',
    file: 'ChallengeApi.kt',
    prefix: "${instanceBase.trimEnd('/')}",
    why: 'The root of the challenge’s instance',
  },
  {
    base: 'site',
    file: 'AuthApi.kt',
    prefix: "${serverUrl.trimEnd('/')}",
    why: 'The server URL the user typed',
  },
  {
    base: 'site',
    file: 'PasskeyApi.kt',
    prefix: '$base',
    why: "serverUrl.trimEnd('/'), the server the user typed",
  },
  {
    base: 'other-host',
    file: 'ActivityWatchSync.kt',
    prefix: '$AW_URL',
    why: 'The local ActivityWatch server',
  },
]

/** Strings that start like an Aurboda URL but are never sent as an API call. */
export const ANDROID_NOT_CALLS: readonly { file: string; text: string; why: string }[] = [
  {
    file: 'CredentialsManager.kt',
    text: "${serverUrl.trimEnd('/')}/api",
    why: 'Defines apiUrl itself',
  },
  {
    file: 'ui/screens/LoginScreen.kt',
    text: '$url/recover-request',
    why: 'Opens the web page for account recovery in the browser',
  },
  {
    file: 'widget/ChallengeWidgetModel.kt',
    text: "${serverUrl.trimEnd('/')}/u/$username",
    why: 'The user’s actor id, compared against standings; never fetched',
  },
]

/** A call the URL can be handed to, by the name it is called with, and the method it sends. */
export const ANDROID_SINKS: Readonly<Record<string, string>> = {
  getJson: 'GET',
  postChunkRaw: 'POST',
  postDataChunked: 'POST',
  postChunkWithRetry: 'POST',
  postEmpty: 'POST',
  sendSingleType: 'POST',
}

/** Calls that take a URL without sending it. */
const ANDROID_NEUTRAL = /^Log\.[dewiv]$/

export interface KotlinString {
  /** Offset of the opening quote. */
  start: number
  /** Offset just past the closing quote. */
  end: number
  content: string
}

export interface KotlinLexed {
  /** The source with comments, and string and char literals' contents, blanked to spaces. */
  masked: string
  strings: KotlinString[]
}

const blank = (s: string) => s.replaceAll(/[^\n]/g, ' ')

/** Splits Kotlin source into code and string literals, keeping every offset. */
export const lexKotlin = (text: string): KotlinLexed => {
  const strings: KotlinString[] = []
  let masked = ''
  let i = 0

  const skipString = (from: number, raw: boolean): number => {
    let j = from + (raw ? 3 : 1)
    while (j < text.length) {
      if (raw && text.startsWith('"""', j)) return j + 3
      const c = text[j]
      if (!raw && c === '\\') j += 2
      else if (!raw && c === '"') return j + 1
      else if (c === '$' && text[j + 1] === '{') j = skipCode(j + 2)
      else j++
    }
    return j
  }

  // Code up to the `}` that closes a template expression; returns the offset after it.
  const skipCode = (from: number): number => {
    let depth = 0
    let j = from
    while (j < text.length) {
      const c = text[j]
      if (c === '"') j = skipString(j, text.startsWith('"""', j))
      else if (c === "'") j = skipChar(j)
      else if (c === '}' && depth === 0) return j + 1
      else {
        if (c === '{') depth++
        if (c === '}') depth--
        j++
      }
    }
    return j
  }

  const skipChar = (from: number): number => {
    const close = text.indexOf("'", from + (text[from + 1] === '\\' ? 3 : 2))
    return close < 0 ? text.length : close + 1
  }

  while (i < text.length) {
    const c = text[i]
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i)
      const stop = end < 0 ? text.length : end
      masked += blank(text.slice(i, stop))
      i = stop
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2)
      const stop = end < 0 ? text.length : end + 2
      masked += blank(text.slice(i, stop))
      i = stop
    } else if (c === '"') {
      const raw = text.startsWith('"""', i)
      const end = skipString(i, raw)
      const quote = raw ? 3 : 1
      strings.push({ content: text.slice(i + quote, end - quote), end, start: i })
      masked += `${'"'.repeat(quote)}${blank(text.slice(i + quote, end - quote))}${'"'.repeat(quote)}`
      i = end
    } else if (c === "'") {
      const end = skipChar(i)
      masked += `'${blank(text.slice(i + 1, end - 1))}'`
      i = end
    } else {
      masked += c
      i++
    }
  }
  return { masked, strings }
}

const URL_PREFIX = /^\$(\{(?:[^{}"]|"[^"]*")*\}|[A-Za-z_]\w*)(?=\/[A-Za-z.])/

/** A Kotlin string template's path, `$x` and `${…}` made `{}`, cut at the query string. */
export const kotlinPath = (template: string): string => {
  let out = ''
  let i = 0
  while (i < template.length) {
    if (template[i] === '?') break
    const simple = /^\$[A-Za-z_]\w*/.exec(template.slice(i))
    if (template.startsWith('${', i)) {
      let depth = 0
      let j = i + 2
      while (j < template.length && (template[j] !== '}' || depth > 0)) {
        if (template[j] === '{') depth++
        if (template[j] === '}') depth--
        j++
      }
      out += PLACEHOLDER
      i = j + 1
    } else if (simple) {
      out += PLACEHOLDER
      i += simple[0].length
    } else {
      out += template[i]
      i++
    }
  }
  return out
}

type Enclosing = { kind: 'call'; open: number } | { kind: 'block'; open: number } | { kind: 'file' }

const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/** The innermost bracket around `pos` in masked source. */
const enclosingBracket = (masked: string, pos: number): Enclosing => {
  const stack: string[] = []
  for (let j = pos - 1; j >= 0; j--) {
    const c = masked[j] ?? ''
    if (c in CLOSERS) stack.push(c)
    else if (c === '(' || c === '[' || c === '{') {
      if (stack.length > 0) {
        stack.pop()
        continue
      }
      if (c === '(') return { kind: 'call', open: j }
      if (c === '{') return { kind: 'block', open: j }
    }
  }
  return { kind: 'file' }
}

const matchingClose = (masked: string, open: number): number => {
  let depth = 0
  for (let j = open; j < masked.length; j++) {
    if (masked[j] === '{') depth++
    else if (masked[j] === '}' && --depth === 0) return j
  }
  return masked.length
}

const CALLEE = /([A-Za-z_][\w.?]*?)\s*(?:<[\w.<>?, ]*>)?\s*$/

const calleeBefore = (masked: string, open: number) => CALLEE.exec(masked.slice(0, open))?.[1] ?? ''

const methodOfCallee = (callee: string): string | undefined => {
  const parts = callee.replaceAll('?', '').split('.')
  const name = parts.at(-1) ?? ''
  const receiver = parts.at(-2) ?? ''
  if (HTTP_METHODS.has(name) && /client$/i.test(receiver)) return name.toUpperCase()
  return parts.length === 1 ? ANDROID_SINKS[name] : undefined
}

const DECLARATION = /\b(?:val|var)\s+([A-Za-z_]\w*)(?:\s*:\s*[\w.<>?, ]+)?\s*=\s*$/

const lineAt = (text: string, pos: number) => text.slice(0, pos).split('\n').length

/**
 * The methods a URL at `pos` is sent with: the call it is an argument of, or, when it is assigned
 * to a `val`, every call that variable is later passed to in the same block.
 */
const androidMethods = (masked: string, pos: number, problems: string[], depth = 0): Set<string> => {
  const methods = new Set<string>()
  const at = enclosingBracket(masked, pos)
  if (at.kind === 'call') {
    const callee = calleeBefore(masked, at.open)
    if (ANDROID_NEUTRAL.test(callee)) return methods
    const method = methodOfCallee(callee)
    if (method) methods.add(method)
    else problems.push(`the URL is passed to \`${callee}\`, which the scanner doesn't know`)
    return methods
  }
  const declared = DECLARATION.exec(masked.slice(Math.max(0, pos - 200), pos))?.[1]
  if (!declared || depth > 3) {
    problems.push('the URL is neither passed to a call nor assigned to a val')
    return methods
  }
  const scopeEnd = at.kind === 'block' ? matchingClose(masked, at.open) : masked.length
  const uses = new RegExp(`(?<![\\w.$])${declared}\\b(?!\\s*=[^=])`, 'g')
  uses.lastIndex = pos
  for (let m = uses.exec(masked); m && m.index < scopeEnd; m = uses.exec(masked)) {
    for (const method of androidMethods(masked, m.index, problems, depth + 1)) methods.add(method)
  }
  if (methods.size === 0 && problems.length === 0) {
    problems.push(`the URL is assigned to ${declared}, which no known call sends`)
  }
  return methods
}

/**
 * Every Aurboda URL one Kotlin file sends. `file` is the path relative to the `net.aurboda` package
 * directory; problems and calls are reported under `reportAs`.
 */
export const scanKotlinFile = (file: string, text: string, reportAs: string): Scan => {
  const { masked, strings } = lexKotlin(text)
  const calls: Call[] = []
  const problems: Problem[] = []
  for (const s of strings) {
    const prefix = URL_PREFIX.exec(s.content)?.[1]
    if (!prefix) continue
    const line = lineAt(text, s.start)
    if (ANDROID_NOT_CALLS.some((n) => n.file === file && n.text === s.content)) continue
    const base = ANDROID_BASES.find(
      (b) => b.prefix === `$${prefix}` && (b.file === undefined || b.file === file),
    )
    if (!base) {
      problems.push({
        file: reportAs,
        line,
        message: `the URL base \`$${prefix}\` is unknown here: add it to ANDROID_BASES or ANDROID_NOT_CALLS`,
      })
      continue
    }
    if (base.base === 'other-host') continue
    const rest = kotlinPath(s.content.slice(prefix.length + 1))
    const urlPath = base.base === 'site' && /^\/api(\/|$)/.test(rest) ? rest.slice(4) : rest
    const found: string[] = []
    const methods = androidMethods(masked, s.start, found)
    for (const message of found) problems.push({ file: reportAs, line, message })
    for (const method of methods) calls.push({ file: reportAs, line, method, path: cleanPath(urlPath) })
  }
  return { calls, problems }
}

const kotlinFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return kotlinFiles(full)
    return entry.name.endsWith('.kt') ? [full] : []
  })

export const scanAndroid = (repoRoot: string): Scan => {
  const packageDir = path.join(repoRoot, ANDROID_PACKAGE)
  const calls: Call[] = []
  const problems: Problem[] = []
  for (const full of kotlinFiles(path.join(repoRoot, ANDROID_SRC))) {
    const rel = path.relative(repoRoot, full).split(path.sep).join('/')
    const inPackage = path.relative(packageDir, full).split(path.sep).join('/')
    const scan = scanKotlinFile(inPackage, fs.readFileSync(full, 'utf8'), rel)
    calls.push(...scan.calls)
    problems.push(...scan.problems)
  }
  return { calls, problems }
}

export const scanWeb = (repoRoot: string): Scan => {
  const webDir = path.join(repoRoot, 'apps/web')
  const src = path.join(webDir, 'src') + path.sep
  const program = createWebProgram(webDir)
  return scanWebProgram(
    program,
    (f) => path.resolve(f).startsWith(src) && isWebSource(f),
    (f) => path.relative(repoRoot, f).split(path.sep).join('/'),
  )
}

export interface ConsumerScan {
  consumers: Consumers
  problems: string[]
}

export const specOperationKeys = (): string[] => specEntries(openApiDocument.paths)

/** Both apps scanned and matched against the spec. */
export const scanConsumers = (
  repoRoot = REPO_ROOT,
  keys: readonly string[] = specOperationKeys(),
): ConsumerScan => {
  const web = resolveCalls(scanWeb(repoRoot), keys, MANUAL_WEB_CALLS)
  const android = resolveCalls(scanAndroid(repoRoot), keys, MANUAL_ANDROID_CALLS)
  return {
    consumers: { android: android.operations, web: web.operations },
    problems: [...android.problems.map((p) => `android: ${p}`), ...web.problems.map((p) => `web: ${p}`)],
  }
}
