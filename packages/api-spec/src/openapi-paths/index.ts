import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { paths as activities } from './activities.ts'
import { paths as admin } from './admin.ts'
import { paths as auth } from './auth.ts'
import { paths as challenges } from './challenges.ts'
import { paths as dashboard } from './dashboard.ts'
import { paths as feed } from './feed.ts'
import { paths as food } from './food.ts'
import { paths as healthBridge } from './health-bridge.ts'
import { paths as locations } from './locations.ts'
import { paths as mastodon } from './mastodon.ts'
import { paths as media } from './media.ts'
import { paths as metrics } from './metrics.ts'
import { paths as nextcloud } from './nextcloud.ts'
import { paths as productivity } from './productivity.ts'
import { paths as profile } from './profile.ts'
import { paths as publicPages } from './public-pages.ts'
import { paths as recipes } from './recipes.ts'
import { paths as rules } from './rules.ts'
import { paths as scorecard } from './scorecard.ts'
import { paths as scrobbleReceiver } from './scrobble-receiver.ts'
import { paths as server } from './server.ts'
import { paths as shares } from './shares.ts'
import { paths as site } from './site.ts'
import { paths as sync } from './sync.ts'
import { paths as tests } from './tests.ts'

/** Paths documented outside `openapi-document.ts`, one module per domain. */
export const ADDED_PATHS: ZodOpenApiPathsObject[] = [
  activities,
  admin,
  auth,
  challenges,
  dashboard,
  feed,
  food,
  healthBridge,
  locations,
  mastodon,
  media,
  metrics,
  nextcloud,
  productivity,
  profile,
  publicPages,
  recipes,
  rules,
  scorecard,
  scrobbleReceiver,
  server,
  shares,
  site,
  sync,
  tests,
]
