import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { paths as activities } from './activities.ts'
import { paths as dashboard } from './dashboard.ts'
import { paths as food } from './food.ts'
import { paths as locations } from './locations.ts'
import { paths as metrics } from './metrics.ts'
import { paths as productivity } from './productivity.ts'
import { paths as profile } from './profile.ts'
import { paths as rules } from './rules.ts'

/** Paths documented outside `openapi-document.ts`, one module per domain. */
export const ADDED_PATHS: ZodOpenApiPathsObject[] = [
  activities,
  dashboard,
  food,
  locations,
  metrics,
  productivity,
  profile,
  rules,
]
