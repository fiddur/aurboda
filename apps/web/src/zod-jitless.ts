import { config } from 'zod'

// Without this every page load logs a blocked eval: zod probes `new Function` when an object schema is
// built, so this has to run before any schema module does.
config({ jitless: true })
