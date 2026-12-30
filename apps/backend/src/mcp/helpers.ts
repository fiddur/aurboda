import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { z } from 'zod'

import { validMetrics } from '@aurboda/api-spec'

import { convertTimestamps } from './tz-utils.ts'

export const metricDescription = `Metric name. Valid metrics: ${validMetrics.join(', ')}`

export const jsonResponse = (data: unknown) => ({
  content: [{ text: JSON.stringify(data, null, 2), type: 'text' as const }],
})

export const tzJsonResponse = (data: unknown, tz: string) => ({
  content: [
    {
      text: JSON.stringify({ ...(convertTimestamps(data, tz) as object), tz }, null, 2),
      type: 'text' as const,
    },
  ],
})

/** A picture the client shows to the model, with a text part beside it. */
export const imageResponse = (image: Buffer, mimeType: string, text: string) => ({
  content: [
    { data: image.toString('base64'), mimeType, type: 'image' as const },
    { text, type: 'text' as const },
  ],
})

export const errorResponse = (message: string) => ({
  content: [{ text: message, type: 'text' as const }],
  isError: true,
})

/**
 * For a tool whose `provider`, `view` or `kind` decides which of its parameters apply: says which of the given ones
 * the chosen value does not take, or null when it takes them all. `chosen` is what was chosen, as `provider "strava"`.
 */
export const untakenParameters = (
  chosen: string,
  given: Readonly<Record<string, unknown>>,
  taken: readonly string[],
): string | null => {
  const untaken = Object.keys(given).filter((name) => given[name] !== undefined && !taken.includes(name))
  return untaken.length === 0 ? null : `${chosen} does not take ${untaken.join(' or ')}.`
}

/** As `untakenParameters`, and says as well which parameter that the chosen value needs is missing. */
export const parameterError = (
  chosen: string,
  given: Readonly<Record<string, unknown>>,
  { needs = [], takes = [] }: { needs?: readonly string[]; takes?: readonly string[] },
): string | null => {
  const untaken = untakenParameters(chosen, given, [...needs, ...takes])
  if (untaken) return untaken
  const missing = needs.filter((name) => given[name] === undefined)
  return missing.length === 0 ? null : `${chosen} needs ${missing.join(' and ')}.`
}

/** For a tool that takes one of several parameters: the error when none, or more than one, of `given` is there. */
export const exactlyOneError = (given: Readonly<Record<string, unknown>>): string | null => {
  const names = Object.keys(given)
  if (names.filter((name) => given[name] !== undefined).length === 1) return null
  return `Give exactly one of ${names.slice(0, -1).join(', ')} and ${names.at(-1)}.`
}

/** What the REST schema of a view says about parameters that the tool's own schema let through. */
export const schemaMessage = (error: z.ZodError): string =>
  error.issues
    .map(({ message, path }) => (path.length === 0 ? message : `${message} at ${path.join('.')}`))
    .join('; ')

/**
 * Helper to parse optional ISO date string (for fields using plain z.string()).
 * Note: Fields using startDateTimeQuerySchema/endDateTimeQuerySchema are already
 * validated by zod, so they can be converted directly with new Date().
 */
export const parseOptionalDate = (dateStr: string): Date | null => {
  const date = new Date(dateStr)
  return isNaN(date.getTime()) ? null : date
}

/** Optional sync provider dependency for tools that trigger auto-sync. */
export type { SyncProvider } from '../services/queries/index.ts'

/** Type alias for McpServer to avoid repetitive imports. */
export type { McpServer }
