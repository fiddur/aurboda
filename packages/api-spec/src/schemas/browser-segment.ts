import { z } from 'zod'

export const browserSegmentSchema = z
  .object({
    offset_sec: z.number().nonnegative().meta({ description: 'Seconds from the original foreground start.' }),
    duration_sec: z.number().positive().meta({ description: 'Seconds covered within the foreground event.' }),
    hostname: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[a-z0-9.[\]:_-]+$/i)
      .meta({ description: 'Site of the active tab, lower case, without scheme, credentials or port.' }),
    path: z
      .string()
      .max(8192)
      .regex(/^\/[^?#\s]*$/)
      .optional()
      .meta({ description: 'Path of the active tab, without query or fragment.' }),
    title: z.string().optional().meta({ description: 'Title of the active tab.' }),
    tab_group: z.string().optional().meta({ description: 'Name of the tab group the active tab is in.' }),
    tab_group_color: z.string().optional().meta({ description: 'Color of that tab group.' }),
    audible: z.boolean().optional().meta({ description: 'True while the tab played sound.' }),
  })
  .meta({
    id: 'BrowserSegment',
    description:
      'Active browser context within one foreground event. Offsets are measured from its original start.',
  })

export type BrowserSegment = z.infer<typeof browserSegmentSchema>
