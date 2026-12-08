/**
 * Resolution algorithm (matches ActivityWatch):
 * - Each category has a regex rule tested against both activity name and window title
 * - If multiple categories match, the deepest one (longest name path) wins
 * - Categories with rule_type 'none' never match directly (but children can)
 */
import type {
  AwCategory,
  CategorizedBrowserSegment,
  CreateScreentimeCategoryBody,
  RecategorizeScreentimeResponse,
} from '@aurboda/api-spec'
import type { AxiosRequestConfig } from 'axios'

import axios, { isAxiosError } from 'axios'

import type { ScreentimeCategory, ScreentimeCategoryInput } from '../db/types.ts'

import { query } from '../db/connection.ts'
import {
  batchUpdateResolvedCategory,
  bulkInsertScreentimeCategories,
  deleteAllScreentimeCategories,
  deleteScreentimeCategoryWithChildren,
  getAllProductivityForCategorization,
  getScreentimeCategories,
  getScreentimeCategoryById,
  insertScreentimeCategory,
  isRecategorizationLockHeld,
  moveScreentimeCategory,
  updateScreentimeActivityCategoryPath,
  updateScreentimeCategory,
  upsertScreentimeCategory,
  withRecategorizationLock,
} from '../db/index.ts'
import { auditError, auditInfo } from './audit-log.ts'
import { rebuildScreentimeSpans, type RebuildScreentimeSpansResult } from './rebuild-screentime-spans.ts'
import { assertPublicUrl, MAX_RESPONSE_BYTES, publicOnlyAgents, SafeFetchError } from './safe-fetch.ts'
import {
  ensureAllCategoriesHaveTypes,
  ensureCategoryHasType,
  recomputeCategoryParentType,
  syncTypeDefMetadataIfOwned,
} from './screentime-category-sync.ts'

/** "Work > Programming" — the joined-string form stored in `activities.data.category_path`. */
const joinPath = (name: string[]): string => name.join(' > ')

const sameNameArray = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((seg, i) => seg === b[i])

/**
 * Find all categories that are descendants of `parent` (strict — excludes
 * `parent` itself). Used to snapshot before a rename / move so the prefix
 * shift can be propagated to descendant activities afterwards.
 */
const findDescendants = (parent: ScreentimeCategory, all: ScreentimeCategory[]): ScreentimeCategory[] =>
  all.filter(
    (c) =>
      c.id !== parent.id &&
      c.name.length > parent.name.length &&
      parent.name.every((seg, i) => c.name[i] === seg),
  )

/**
 * Cascade a rename to descendant rows: any category whose `name[]` started
 * with `oldPrefix` gets its prefix swapped for `newPrefix`. Mirrors the
 * descendant-handling SQL inside `moveScreentimeCategory`. No-op when the
 * prefix didn't change.
 */
const cascadeNamePrefix = async (
  user: string,
  parentId: string,
  oldPrefix: string[],
  newPrefix: string[],
): Promise<void> => {
  if (sameNameArray(oldPrefix, newPrefix)) return
  await query(
    user,
    `UPDATE screentime_categories
       SET name = $1 || name[$2:], updated_at = NOW()
     WHERE id != $3 AND name[1:$4] = $5`,
    [newPrefix, oldPrefix.length + 1, parentId, oldPrefix.length, oldPrefix],
  )
}

/** Best-effort propagation of a category rename or move to existing screentime
 *  activities. Updates `data.category_path` from the old joined string to the
 *  new one for activities under this category's slug. Logged on success;
 *  failures are audit-logged so the CRUD response isn't blocked.
 */
const propagateCategoryPath = async (
  user: string,
  slug: string | undefined,
  oldName: string[],
  newName: string[],
): Promise<void> => {
  if (!slug) return
  // Short-circuit lives in `updateScreentimeActivityCategoryPath` itself —
  // pass through and let the helper decide whether the UPDATE runs.
  const oldPath = joinPath(oldName)
  const newPath = joinPath(newName)
  try {
    const updated = await updateScreentimeActivityCategoryPath(user, slug, oldPath, newPath)
    if (updated > 0) {
      auditInfo(user, 'data', 'Updated screentime activities for category rename/move', {
        new_path: newPath,
        old_path: oldPath,
        slug,
        updated,
      })
    }
  } catch (err) {
    console.error(`⚠️ Failed to propagate category path change for slug ${slug}:`, err)
    auditError(user, 'data', 'Failed to propagate category path change', {
      error: String(err),
      slug,
    })
  }
}

interface CompiledRule {
  category: ScreentimeCategory
  regex: RegExp
}

export const compileRules = (categories: ScreentimeCategory[]): CompiledRule[] =>
  categories
    .filter((c) => c.rule_type === 'regex' && c.rule_regex)
    .map((c) => ({
      category: c,
      regex: new RegExp(c.rule_regex!, (c.ignore_case ? 'i' : '') + 'm'),
    }))

/**
 * Returns the deepest matching category's name path, or null if no match.
 */
export const resolveCategory = (
  activity: string,
  title: string | undefined | null,
  compiledRules: CompiledRule[],
  site?: CategorizedBrowserSegment,
): string[] | null => {
  const fields = [activity, title]
  if (site) fields.push(site.hostname, site.path, site.hostname + (site.path ?? ''))
  const matches = compiledRules.filter(({ regex }) => fields.some((value) => value && regex.test(value)))

  if (matches.length === 0) return null

  let deepest = matches[0]
  for (let i = 1; i < matches.length; i++) {
    if (matches[i].category.name.length > deepest.category.name.length) {
      deepest = matches[i]
    }
  }

  return deepest.category.name
}

/**
 * Resolve the effective color for a category path by walking up parents.
 * Returns the first color found, or undefined if none set.
 */
export const getColorForCategory = (
  categoryPath: string[],
  allCategories: ScreentimeCategory[],
): string | undefined => {
  const exact = allCategories.find(
    (c) => c.name.length === categoryPath.length && c.name.every((n, i) => n === categoryPath[i]),
  )
  if (exact?.color) return exact.color

  for (let depth = categoryPath.length - 1; depth > 0; depth--) {
    const parentPath = categoryPath.slice(0, depth)
    const parent = allCategories.find(
      (c) => c.name.length === parentPath.length && c.name.every((n, i) => n === parentPath[i]),
    )
    if (parent?.color) return parent.color
  }

  return undefined
}

const categorizeSegments = (
  activity: string,
  title: string | undefined,
  segments: CategorizedBrowserSegment[],
  rules: CompiledRule[],
): CategorizedBrowserSegment[] =>
  segments.map((segment) => ({
    ...segment,
    resolved_category: resolveCategory(activity, segment.title ?? title, rules, segment) ?? undefined,
  }))

const BATCH_SIZE = 500

const sameCategory = (a: string[] | null, b: string[] | null): boolean =>
  a === null || b === null ? a === b : sameNameArray(a, b)

export interface RecategorizeResult {
  records_updated: number
  spans?: RebuildScreentimeSpansResult
}

const recategorizeOnce = async (
  user: string,
  { rebuildSpans }: { rebuildSpans: boolean },
): Promise<RecategorizeResult> => {
  const categories = await getScreentimeCategories(user)
  const compiledRules = compileRules(categories)

  const records = await getAllProductivityForCategorization(user)
  if (records.length === 0) {
    return rebuildSpans
      ? { records_updated: 0, spans: await rebuildScreentimeSpans(user) }
      : { records_updated: 0 }
  }

  let changed = 0

  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    const batch = records.slice(i, i + BATCH_SIZE)
    const updates = batch.flatMap((r) => {
      const resolved_category = resolveCategory(r.activity, r.title, compiledRules)
      const browser_segments =
        r.browser_segments && categorizeSegments(r.activity, r.title, r.browser_segments, compiledRules)
      const segmentsChanged = browser_segments?.some(
        (segment, index) =>
          !sameCategory(
            segment.resolved_category ?? null,
            r.browser_segments?.[index]?.resolved_category ?? null,
          ),
      )
      if (!segmentsChanged && sameCategory(resolved_category, r.resolved_category)) return []
      return [
        {
          id: r.id,
          resolved_category,
          ...(segmentsChanged && { browser_segments, previous_segments: r.browser_segments }),
        },
      ]
    })
    if (updates.length === 0) continue

    await batchUpdateResolvedCategory(user, updates)
    changed += updates.length
  }

  if (changed === 0 && !rebuildSpans) return { records_updated: 0 }
  return { records_updated: changed, spans: await rebuildScreentimeSpans(user) }
}

interface WaitingRun {
  rebuildSpans: boolean
  promise?: Promise<RecategorizeResult>
}

interface UserRuns {
  running?: Promise<RecategorizeResult>
  waiting?: WaitingRun
}

const runs = new Map<string, UserRuns>()

const settled = (promise: Promise<unknown>): Promise<void> =>
  promise.then(
    () => undefined,
    () => undefined,
  )

const startRun = (user: string, entry: UserRuns, rebuildSpans: boolean): Promise<RecategorizeResult> => {
  const run = withRecategorizationLock(user, () => recategorizeOnce(user, { rebuildSpans }))
  entry.running = run
  void settled(run).then(() => {
    if (entry.running === run) entry.running = undefined
    if (!entry.running && !entry.waiting && runs.get(user) === entry) runs.delete(user)
  })
  return run
}

/**
 * Runs one at a time per user, so an older rule version never writes after a newer one was read. A
 * call during a run waits for it; calls while one is already waiting share that waiting run (and
 * its result), with `rebuildSpans` if any of them asked for it. Each run holds the user's
 * recategorization lock, which also keeps runs on other processes apart.
 *
 * `rebuildSpans` forces the span rebuild even when no record changes category:
 * the explicit recategorize call, and edits to a category's exclusion or score,
 * change what the spans look like without changing what the records resolve to.
 */
export const recategorizeAll = (
  user: string,
  { rebuildSpans = false }: { rebuildSpans?: boolean } = {},
): Promise<RecategorizeResult> => {
  const entry = runs.get(user) ?? {}
  runs.set(user, entry)
  if (entry.waiting?.promise) {
    entry.waiting.rebuildSpans ||= rebuildSpans
    return entry.waiting.promise
  }
  if (!entry.running) return startRun(user, entry, rebuildSpans)

  const waiting: WaitingRun = { rebuildSpans }
  const promise = settled(entry.running).then(() => {
    entry.waiting = undefined
    return startRun(user, entry, waiting.rebuildSpans)
  })
  waiting.promise = promise
  entry.waiting = waiting
  return promise
}

export const isRecategorizing = async (user: string): Promise<boolean> =>
  runs.has(user) || (await isRecategorizationLockHeld(user))

export const toRecategorizeResponseFields = ({
  records_updated,
  spans,
}: RecategorizeResult): Omit<RecategorizeScreentimeResponse, 'success'> => ({
  records_updated,
  ...(spans
    ? { spans_deduplicated: spans.deduplicated, spans_removed: spans.removed, spans_upserted: spans.upserted }
    : {}),
})

/**
 * Resolve categories for a batch of productivity records (for use during sync insert).
 * Mutates the records in place by setting resolved_category.
 */
export const categorizeRecords = (
  records: Array<{
    activity: string
    title?: string
    resolved_category?: string[] | null
    browser_segments?: CategorizedBrowserSegment[]
  }>,
  compiledRules: CompiledRule[],
): void => {
  for (const record of records) {
    record.resolved_category = resolveCategory(record.activity, record.title, compiledRules) ?? undefined
    if (record.browser_segments) {
      record.browser_segments = categorizeSegments(
        record.activity,
        record.title,
        record.browser_segments,
        compiledRules,
      )
    }
  }
}

export const listCategories = async (user: string) => getScreentimeCategories(user)

export const createCategory = async (user: string, input: ScreentimeCategoryInput) => {
  const result = await insertScreentimeCategory(user, input)

  // Mirror into activity_type_definitions so screentime activities for this
  // category will use a derived type (one type per category) instead of the
  // generic `screentime` umbrella.
  try {
    const all = await getScreentimeCategories(user)
    const slug = await ensureCategoryHasType(user, result, all)
    result.activity_type_name = slug
  } catch (err) {
    // Log to stderr too — auditError alone hides this from runtime dashboards.
    console.error(`⚠️ Failed to mirror screentime category ${result.id} to activity type:`, err)
    auditError(user, 'data', 'Failed to mirror category to activity type', { error: String(err) })
  }

  if (input.rule_type === 'regex' && input.rule_regex) {
    recategorizeAll(user).catch((err) => {
      auditError(user, 'data', 'Recategorization failed', { error: String(err) })
    })
  }

  return result
}

/**
 * Rules and name change what the records resolve to; exclusion and score only
 * change the spans built from them, so those force the rebuild. Null when the
 * edit touches neither.
 */
const recategorizationAfterEdit = (
  input: Partial<ScreentimeCategoryInput>,
): { rebuildSpans: boolean } | null => {
  const resolutionChanged =
    input.rule_type !== undefined ||
    input.rule_regex !== undefined ||
    input.ignore_case !== undefined ||
    input.name !== undefined
  const spansChanged = input.exclude_from_screentime !== undefined || input.score !== undefined
  return resolutionChanged || spansChanged ? { rebuildSpans: spansChanged } : null
}

export const modifyCategory = async (user: string, id: string, input: Partial<ScreentimeCategoryInput>) => {
  // Snapshot the pre-update row AND its descendants so a name change can
  // (a) cascade the prefix shift to descendant rows and (b) propagate path
  // updates to activities for the renamed category AND each affected
  // descendant. Skip if the row didn't exist; updateScreentimeCategory
  // returns null in that case anyway.
  const before = await getScreentimeCategoryById(user, id)
  const descendantsBefore =
    before && input.name !== undefined ? findDescendants(before, await getScreentimeCategories(user)) : []

  const result = await updateScreentimeCategory(user, id, input)

  if (before && result) {
    if (input.name !== undefined && !sameNameArray(before.name, result.name)) {
      // Cascade the prefix shift to descendant rows. updateScreentimeCategory
      // only updates the row itself; without this, descendants' name arrays
      // would be left starting with the old prefix and silently diverge.
      await cascadeNamePrefix(user, id, before.name, result.name)

      await propagateCategoryPath(user, result.activity_type_name, before.name, result.name)
      for (const desc of descendantsBefore) {
        const newDescName = [...result.name, ...desc.name.slice(before.name.length)]
        await propagateCategoryPath(user, desc.activity_type_name, desc.name, newDescName)
      }
    }
    if (input.name !== undefined || input.color !== undefined) {
      try {
        await syncTypeDefMetadataIfOwned(user, result)
      } catch (err) {
        console.error(`⚠️ Failed to sync type-def metadata for category ${id}:`, err)
        auditError(user, 'data', 'Failed to sync type-def metadata', { error: String(err) })
      }
    }
  }

  const recategorize = recategorizationAfterEdit(input)
  if (recategorize) {
    recategorizeAll(user, recategorize).catch((err) => {
      auditError(user, 'data', 'Recategorization failed', { error: String(err) })
    })
  }

  return result
}

/**
 * Delete a screentime category (and its descendants). The linked activity type
 * stays. Screentime spans are derived from the productivity records, so the
 * rebuild after recategorization re-derives them under whatever the records
 * resolve to now; a span deleted by hand comes back on the next rebuild, so
 * delete the underlying records instead.
 */
export const removeCategory = async (user: string, id: string) => {
  const count = await deleteScreentimeCategoryWithChildren(user, id)

  if (count > 0) {
    recategorizeAll(user).catch((err) => {
      auditError(user, 'data', 'Recategorization failed', { error: String(err) })
    })
  }

  return count
}

export const getCategoryById = async (user: string, id: string) => getScreentimeCategoryById(user, id)

export const upsertCategory = async (user: string, id: string, input: ScreentimeCategoryInput) => {
  const before = await getScreentimeCategoryById(user, id)
  const result = await upsertScreentimeCategory(user, id, input)

  // Mirror into activity_type_definitions (idempotent — no-op if already linked).
  try {
    const all = await getScreentimeCategories(user)
    const slug = await ensureCategoryHasType(user, result, all)
    result.activity_type_name = slug
  } catch (err) {
    console.error(`⚠️ Failed to mirror screentime category ${result.id} to activity type:`, err)
    auditError(user, 'data', 'Failed to mirror category to activity type', { error: String(err) })
  }

  // `before` is null on the create branch of upsert; in that case there's
  // nothing to propagate.
  if (before) {
    await propagateCategoryPath(user, result.activity_type_name, before.name, result.name)
    try {
      await syncTypeDefMetadataIfOwned(user, result)
    } catch (err) {
      console.error(`⚠️ Failed to sync type-def metadata for category ${id}:`, err)
      auditError(user, 'data', 'Failed to sync type-def metadata', { error: String(err) })
    }
  }

  recategorizeAll(user, { rebuildSpans: true }).catch((err) => {
    auditError(user, 'data', 'Recategorization failed', { error: String(err) })
  })

  return result
}

export const moveCategoryToParent = async (user: string, id: string, newParentId: string | null) => {
  // Resolve the new parent's name path (null = move to top level)
  const newParentName = newParentId
    ? ((await getScreentimeCategoryById(user, newParentId))?.name ?? null)
    : null

  // Snapshot all categories *before* the move so we can compute old paths for
  // the moved category AND its descendants (whose array prefix shifts during
  // moveScreentimeCategory).
  const before = await getScreentimeCategories(user)
  const movedBefore = before.find((c) => c.id === id)
  const descendantsBefore =
    movedBefore !== undefined
      ? before.filter(
          (c) =>
            c.id !== id &&
            c.name.length > movedBefore.name.length &&
            movedBefore.name.every((seg, i) => c.name[i] === seg),
        )
      : []

  const result = await moveScreentimeCategory(user, id, newParentName)

  if (result.updated > 0 && movedBefore) {
    // Recompute parent_type for the moved category and any descendants whose
    // path prefix changed. Slugs themselves are stable; only `parent_type`
    // walks to mirror the new hierarchy.
    try {
      const after = await getScreentimeCategories(user)
      const moved = after.find((c) => c.id === id)
      if (moved) {
        await recomputeCategoryParentType(user, moved, after)
        const descendants = after.filter(
          (c) =>
            c.id !== id &&
            c.name.length > moved.name.length &&
            moved.name.every((seg, i) => c.name[i] === seg),
        )
        for (const desc of descendants) await recomputeCategoryParentType(user, desc, after)

        // Propagate path changes to existing screentime activities.
        // The moved category's path always changes; descendants' paths shift
        // by the prefix delta. Match each old/new pair by id so we cover the
        // descendants whose name array was rewritten in DB.
        await propagateCategoryPath(user, moved.activity_type_name, movedBefore.name, moved.name)
        for (const descBefore of descendantsBefore) {
          const descAfter = after.find((c) => c.id === descBefore.id)
          if (!descAfter) continue
          await propagateCategoryPath(user, descAfter.activity_type_name, descBefore.name, descAfter.name)
        }
      }
    } catch (err) {
      console.error('⚠️ Failed to recompute activity-type parent after move:', err)
      auditError(user, 'data', 'Failed to recompute activity-type parent after move', {
        error: String(err),
      })
    }

    recategorizeAll(user).catch((err) => {
      auditError(user, 'data', 'Recategorization after move failed', { error: String(err) })
    })
  }

  return result
}

export const convertAwCategories = (awCategories: AwCategory[]): CreateScreentimeCategoryBody[] =>
  awCategories
    .filter((c) => {
      return !(c.name.length === 1 && c.name[0] === 'Uncategorized')
    })
    .map((c, i) => ({
      color: c.data?.color || undefined,
      ignore_case: c.rule?.ignore_case ?? true,
      name: c.name,
      rule_regex: c.rule?.type === 'regex' ? c.rule.regex : undefined,
      rule_type: c.rule?.type === 'regex' ? ('regex' as const) : ('none' as const),
      score: c.data?.score != null ? c.data.score : undefined,
      sort_order: i,
    }))

export const importFromActivityWatch = async (
  user: string,
  awCategories: AwCategory[],
  replace: boolean,
): Promise<ScreentimeCategory[]> => {
  const converted = convertAwCategories(awCategories)

  if (replace) {
    await deleteAllScreentimeCategories(user)
  }

  const result = await bulkInsertScreentimeCategories(
    user,
    converted.map((c) => ({
      color: c.color,
      ignore_case: c.ignore_case ?? true,
      name: c.name,
      rule_regex: c.rule_regex,
      rule_type: c.rule_type ?? 'none',
      score: c.score,
      sort_order: c.sort_order,
    })),
  )

  try {
    await ensureAllCategoriesHaveTypes(user, result)
  } catch (err) {
    console.error('⚠️ Failed to mirror imported categories to activity types:', err)
    auditError(user, 'data', 'Failed to mirror imported categories to activity types', {
      error: String(err),
    })
  }

  recategorizeAll(user).catch((err) => {
    auditError(user, 'data', 'Recategorization after AW import failed', { error: String(err) })
  })

  return result
}

export class AwCategoryFetchError extends Error {
  readonly status: 400 | 502

  constructor(message: string, status: 400 | 502) {
    super(message)
    this.name = 'AwCategoryFetchError'
    this.status = status
  }
}

export const PRIVATE_ACTIVITYWATCH_ADDRESS_MESSAGE =
  'The ActivityWatch address is private (local network or loopback); the server admin can allow it with ACTIVITYWATCH_ALLOW_PRIVATE_ADDRESSES=true'

const INVALID_ACTIVITYWATCH_URL_MESSAGE = 'The ActivityWatch URL is not a valid http(s) URL'

const AW_REQUEST_TIMEOUT_MS = 8000

export type AwSettingsHttp = (url: string, config: AxiosRequestConfig) => Promise<{ data: unknown }>

export interface FetchAwCategoriesDeps {
  allowPrivate: boolean
  assertPublic?: (url: string) => Promise<void>
  http?: AwSettingsHttp
}

export const activityWatchAllowsPrivateAddresses = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.ACTIVITYWATCH_ALLOW_PRIVATE_ADDRESSES === 'true'

const awSettingsUrl = (serverUrl: string): URL => {
  let url: URL
  try {
    url = new URL(`${serverUrl.replace(/\/+$/, '')}/api/0/settings`)
  } catch {
    throw new AwCategoryFetchError(INVALID_ACTIVITYWATCH_URL_MESSAGE, 400)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AwCategoryFetchError(INVALID_ACTIVITYWATCH_URL_MESSAGE, 400)
  }
  return url
}

const errorCode = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

/**
 * Through the pinned agents a private address surfaces as an AxiosError whose
 * code is the lookup's `private_address`, not as a SafeFetchError.
 */
const toAwCategoryFetchError = (error: unknown, origin: string): AwCategoryFetchError => {
  if (error instanceof SafeFetchError && error.code !== 'dns') {
    return error.code === 'private_address'
      ? new AwCategoryFetchError(PRIVATE_ACTIVITYWATCH_ADDRESS_MESSAGE, 400)
      : new AwCategoryFetchError(INVALID_ACTIVITYWATCH_URL_MESSAGE, 400)
  }
  if (isAxiosError(error)) {
    if (error.code === 'private_address') {
      return new AwCategoryFetchError(PRIVATE_ACTIVITYWATCH_ADDRESS_MESSAGE, 400)
    }
    const response = error.response
    if (response) {
      return new AwCategoryFetchError(
        `ActivityWatch answered ${response.status} ${response.statusText}`.trim(),
        502,
      )
    }
  }
  return new AwCategoryFetchError(
    `Could not reach ActivityWatch at ${origin} (${errorCode(error) ?? 'no response'})`,
    502,
  )
}

const settingsClasses = (data: unknown): unknown =>
  typeof data === 'object' && data !== null ? (data as { classes?: unknown }).classes : undefined

export const createFetchAwCategories = (deps: FetchAwCategoriesDeps) => {
  const request: AwSettingsHttp = deps.http ?? ((url, config) => axios.get(url, config))
  const assertPublic = deps.assertPublic ?? assertPublicUrl

  return async (serverUrl: string): Promise<AwCategory[]> => {
    const url = awSettingsUrl(serverUrl)
    let data: unknown
    try {
      if (!deps.allowPrivate) await assertPublic(url.toString())
      const response = await request(url.toString(), {
        ...(deps.allowPrivate ? {} : publicOnlyAgents),
        headers: { Accept: 'application/json' },
        maxBodyLength: MAX_RESPONSE_BYTES,
        maxContentLength: MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        timeout: AW_REQUEST_TIMEOUT_MS,
      })
      data = response.data
    } catch (error) {
      throw toAwCategoryFetchError(error, url.origin)
    }

    const classes = settingsClasses(data)
    if (!Array.isArray(classes)) {
      throw new AwCategoryFetchError('No categories found in ActivityWatch settings', 502)
    }
    return classes as AwCategory[]
  }
}

export const fetchAwCategories = (serverUrl: string): Promise<AwCategory[]> =>
  createFetchAwCategories({ allowPrivate: activityWatchAllowsPrivateAddresses() })(serverUrl)
