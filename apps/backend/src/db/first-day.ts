import { categoryFirstSpanSql, subcategoryLikePattern } from '../services/screentime-sql.ts'
import { query } from './connection.ts'
import { queryUserPattern } from './user-pattern.ts'

interface FirstDayRow {
  first_day: string | null
}

const firstDayIn = ({ rows }: { rows: FirstDayRow[] }): string | undefined => rows[0]?.first_day ?? undefined

const firstDayOf = async (user: string, sql: string, params: unknown[]): Promise<string | undefined> =>
  firstDayIn(await query<FirstDayRow>(user, sql, params))

const liveActivitySql = 'deleted_at IS NULL AND superseded_by IS NULL'

export const getFirstActivityDay = (user: string, types: string[], tz: string): Promise<string | undefined> =>
  types.length === 0
    ? Promise.resolve(undefined)
    : firstDayOf(
        user,
        `SELECT to_char(min(start_time) AT TIME ZONE $2::text, 'YYYY-MM-DD') AS first_day
           FROM activities
          WHERE activity_type = ANY($1::text[]) AND ${liveActivitySql}`,
        [types, tz],
      )

export const getFirstActivityDayMatching = async (
  user: string,
  pattern: string,
  tz: string,
): Promise<string | undefined> =>
  firstDayIn(
    await queryUserPattern<FirstDayRow>(
      user,
      `SELECT to_char(min(start_time) AT TIME ZONE $2::text, 'YYYY-MM-DD') AS first_day
         FROM activities
        WHERE activity_type ~* $1 AND ${liveActivitySql}`,
      [pattern, tz],
    ),
  )

/** The first local day in `tz` of a screentime span in the category path or one of its sub-categories. */
export const getFirstCategoryDay = (
  user: string,
  categoryPath: string,
  tz: string,
): Promise<string | undefined> =>
  firstDayOf(
    user,
    `SELECT to_char(first_day, 'YYYY-MM-DD') AS first_day FROM (${categoryFirstSpanSql('$1', '$2', '$3')}) f`,
    [categoryPath, tz, subcategoryLikePattern(categoryPath)],
  )

export const getFirstMetricDay = (
  user: string,
  metric: string,
  sources: string[] | null,
  tz: string,
): Promise<string | undefined> =>
  firstDayOf(
    user,
    `SELECT to_char(min(time) AT TIME ZONE $2::text, 'YYYY-MM-DD') AS first_day
       FROM time_series
      WHERE metric = $1 AND deleted_at IS NULL${sources ? ' AND source = ANY($3::text[])' : ''}`,
    sources ? [metric, tz, sources] : [metric, tz],
  )
