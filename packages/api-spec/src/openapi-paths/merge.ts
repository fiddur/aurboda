import type { ZodOpenApiPathItemObject, ZodOpenApiPathsObject } from 'zod-openapi'

/** Joins path objects into one; two definitions of the same operation is a mistake, not an override. */
export const mergePaths = (...sources: ZodOpenApiPathsObject[]): ZodOpenApiPathsObject => {
  const merged: Record<string, ZodOpenApiPathItemObject> = {}
  for (const source of sources) {
    for (const [path, item] of Object.entries(source) as [string, ZodOpenApiPathItemObject][]) {
      const existing = merged[path] ?? {}
      for (const key of Object.keys(item)) {
        if (key in existing) throw new Error(`OpenAPI path ${path} defines ${key} twice`)
      }
      merged[path] = { ...existing, ...item }
    }
  }
  return merged
}
