/**
 * The OpenAPI document the Kotlin models are generated from: the full document without the
 * paths whose payloads the Kotlin generator cannot express (timeline and feed entries' structured
 * payload, the dashboard widgets' `data: null` variant), and without every schema only those
 * paths reached. A property with a `default` is required in the document (the server always sends
 * it), but the generator writes that default into Kotlin only for a plain boolean, number or
 * string; any other such property leaves `required`, so that a server without the field still
 * decodes (into `null`). `kotlinSkippedProperties` leaves out what no Kotlin code reads and the
 * generated model could not decode.
 */

export const kotlinSkippedPaths: readonly string[] = [
  '/dashboard/data',
  '/feed',
  '/people/{id}/posts',
  '/public/official-feed',
  '/public/{username}/feed',
  '/public/{username}/posts',
  '/public/{username}/{slug}',
  '/shared-dashboards/{id}/data',
]

/**
 * A scorecard's `source` becomes a sealed interface without serializable subclasses, so one assessment
 * challenge would fail the decoding of the app's whole list of challenges.
 */
const kotlinSkippedProperties: Readonly<Record<string, readonly string[]>> = {
  ChallengeSpec: ['scorecard'],
  ChallengeSpecOutput: ['scorecard'],
}

export const isKotlinSkippedPath = (path: string): boolean =>
  kotlinSkippedPaths.some((skipped) => path === skipped || path.startsWith(`${skipped}/`))

interface OpenApiLike {
  components?: object
  paths?: object
}

type Components = Record<string, Record<string, unknown> | undefined>

const REF_PREFIX = '#/components/'

const collectRefs = (value: unknown, into: Set<string>): void => {
  if (value == null || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (key === '$ref' && typeof child === 'string' && child.startsWith(REF_PREFIX)) into.add(child)
    else collectRefs(child, into)
  }
}

const resolveRef = (components: Components, ref: string): unknown => {
  const [kind, name] = ref.slice(REF_PREFIX.length).split('/', 2)
  return components[kind]?.[name]
}

const reachableRefs = (components: Components, roots: unknown[], rootRefs: string[] = []): Set<string> => {
  const seen = new Set(rootRefs)
  const queue = [...rootRefs]
  const visit = (value: unknown) => {
    const found = new Set<string>()
    collectRefs(value, found)
    for (const ref of found) {
      if (seen.has(ref)) continue
      seen.add(ref)
      queue.push(ref)
    }
  }
  roots.forEach(visit)
  for (let ref = queue.pop(); ref !== undefined; ref = queue.pop()) visit(resolveRef(components, ref))
  return seen
}

const componentRefs = (components: Components): string[] =>
  Object.entries(components).flatMap(([kind, entries]) =>
    Object.keys(entries ?? {}).map((name) => `${REF_PREFIX}${kind}/${name}`),
  )

const generatorKeepsDefault = (property: Record<string, unknown>): boolean =>
  !('$ref' in property) &&
  typeof property.type === 'string' &&
  ['boolean', 'integer', 'number', 'string'].includes(property.type)

const withoutUndefaultedRequired = (schema: unknown): unknown => {
  if (schema == null || typeof schema !== 'object') return schema
  const { properties, required, ...rest } = schema as Record<string, unknown>
  if (properties == null || typeof properties !== 'object' || !Array.isArray(required)) return schema
  const props = properties as Record<string, Record<string, unknown> | undefined>
  const stillRequired = required.filter((name: unknown) => {
    const property = typeof name === 'string' ? props[name] : undefined
    return property == null || !('default' in property) || generatorKeepsDefault(property)
  })
  return stillRequired.length > 0 ? { ...rest, properties, required: stillRequired } : { ...rest, properties }
}

const withoutSkippedProperties = (name: string, schema: unknown): unknown => {
  const skipped = kotlinSkippedProperties[name]
  if (!skipped || schema == null || typeof schema !== 'object' || !('properties' in schema)) return schema
  const properties = Object.fromEntries(
    Object.entries(schema.properties ?? {}).filter(([property]) => !skipped.includes(property)),
  )
  return { ...schema, properties }
}

/**
 * Components no path reaches in the full document (a model registered for clients, such as
 * `WellKnownAurboda`) stay, with everything they reach: they were never there for a path.
 */
export const kotlinOpenApiDocument = <T extends OpenApiLike>(document: T): T => {
  const documented = (document.components ?? {}) as Components
  const components: Components = {
    ...documented,
    schemas: Object.fromEntries(
      Object.entries(documented.schemas ?? {}).map(([name, schema]) => [
        name,
        withoutSkippedProperties(name, schema),
      ]),
    ),
  }
  const allPaths = (document.paths ?? {}) as Record<string, unknown>
  const reachedByPaths = reachableRefs(documented, [allPaths])
  const registered = componentRefs(documented).filter((ref) => !reachedByPaths.has(ref))
  const paths = Object.fromEntries(Object.entries(allPaths).filter(([path]) => !isKotlinSkippedPath(path)))
  const kept = reachableRefs(components, [paths], registered)
  const schemas = Object.fromEntries(
    Object.entries(components.schemas ?? {})
      .filter(([name]) => kept.has(`${REF_PREFIX}schemas/${name}`))
      .map(([name, schema]) => [name, withoutUndefaultedRequired(schema)]),
  )
  return {
    ...document,
    paths,
    ...(document.components ? { components: { ...document.components, schemas } } : {}),
  }
}
