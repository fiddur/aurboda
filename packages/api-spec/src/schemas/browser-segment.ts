import { z } from 'zod'

export const browserSegmentSchema = z
  .object({
    offset_sec: z.number().nonnegative().meta({ description: 'Seconds from the original foreground start.' }),
    duration_sec: z.number().positive().meta({ description: 'Seconds covered within the foreground event.' }),
    hostname: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[a-z0-9.[\]:_-]+$/i),
    path: z
      .string()
      .max(8192)
      .regex(/^\/[^?#\s]*$/)
      .optional(),
    title: z.string().optional(),
    tab_group: z.string().optional(),
    tab_group_color: z.string().optional(),
    audible: z.boolean().optional(),
  })
  .meta({
    id: 'BrowserSegment',
    description:
      'Active browser context within one foreground event. Offsets are measured from its original start.',
  })

export const categorizedBrowserSegmentSchema = browserSegmentSchema
  .extend({ resolved_category: z.array(z.string()).optional() })
  .meta({ id: 'CategorizedBrowserSegment' })

export type BrowserSegment = z.infer<typeof browserSegmentSchema>
export type CategorizedBrowserSegment = z.infer<typeof categorizedBrowserSegmentSchema>
