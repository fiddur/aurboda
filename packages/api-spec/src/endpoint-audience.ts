/**
 * Who may call each operation of the OpenAPI spec. An operation without `bearerAuth` security names its
 * audience in an `x-audience` key; a bearer operation's audience is derived from its path.
 */

/** The audiences of operations a client calls without an Aurboda bearer token, the `user` exception aside. */
export const PROXY_AUDIENCES = ['public', 'login', 'federation', 'webhook', 'token_url'] as const

export const NON_BEARER_AUDIENCES = [...PROXY_AUDIENCES, 'user'] as const

export const AUDIENCES = [...NON_BEARER_AUDIENCES, 'admin'] as const

export type ProxyAudience = (typeof PROXY_AUDIENCES)[number]
export type Audience = (typeof AUDIENCES)[number]

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]

export interface AudienceOperation {
  tags?: readonly string[]
  security?: readonly Readonly<Record<string, unknown>>[]
  summary?: string
  'x-audience'?: unknown
}

export interface AudiencePathItem {
  servers?: readonly unknown[]
}

export interface DocumentOperation {
  method: HttpMethod
  operation: AudienceOperation
  path: string
  /** Served at the site root (`servers: SITE_ROOT_SERVERS`), not under `/api`. */
  siteRoot: boolean
}

export const isAudience = (value: unknown): value is Audience =>
  typeof value === 'string' && (AUDIENCES as readonly string[]).includes(value)

export const isBearerOperation = (operation: AudienceOperation): boolean =>
  operation.security?.some((requirement) => 'bearerAuth' in requirement) ?? false

/** Every operation of a document's `paths`, in document order. */
export const operationsOf = (paths: Readonly<Record<string, unknown>> | undefined): DocumentOperation[] =>
  Object.entries(paths ?? {}).flatMap(([path, item]) => {
    const pathItem = item as AudiencePathItem & Partial<Record<HttpMethod, AudienceOperation>>
    return HTTP_METHODS.flatMap((method) => {
      const operation = pathItem[method]
      return operation === undefined
        ? []
        : [{ method, operation, path, siteRoot: pathItem.servers !== undefined }]
    })
  })

export const operationKey = (method: string, path: string): string => `${method.toUpperCase()} ${path}`

export const audienceOf = (path: string, method: string, operation: AudienceOperation): Audience => {
  const explicit = operation['x-audience']
  if (explicit !== undefined) {
    if (!isAudience(explicit)) {
      throw new Error(`${operationKey(method, path)} has an unknown x-audience: ${JSON.stringify(explicit)}`)
    }
    return explicit
  }
  if (!isBearerOperation(operation)) {
    throw new Error(`${operationKey(method, path)} has no bearerAuth security and no x-audience`)
  }
  return path.startsWith('/admin/') ? 'admin' : 'user'
}
