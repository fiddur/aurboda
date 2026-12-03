import {
  type ChangelogQuery,
  changelogQuerySchema,
  type ChangelogRelease,
  type ChangelogResponse,
} from '@aurboda/api-spec'

import { changelogPage } from '../services/changelog.ts'
import { type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateQuery } from '../validation.ts'

export const createChangelogRouter = (releases: readonly ChangelogRelease[]): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, ChangelogResponse, unknown, ChangelogQuery>(
    '/',
    validateQuery(changelogQuerySchema),
    async (req, res) => {
      res.json({ ...changelogPage(releases, req.query), success: true })
    },
  )

  return router
}
