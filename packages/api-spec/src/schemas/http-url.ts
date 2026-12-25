import { z } from 'zod'

/** An absolute http(s) URL. A plain `z.url()` takes any scheme, `javascript:` included. */
export const httpUrlSchema = z.url({ protocol: /^https?$/ })
