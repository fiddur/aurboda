/**
 * A provider's OAuth redirect carries no Aurboda login, so its callback only hands the code and
 * state to the signed-in page (`handOverOAuthCallback`), which finishes the sign-in through an
 * authenticated POST whose answer is an `OAuthCompletion`.
 */

export type OAuthRefusal = 'not_configured' | 'invalid_state' | 'wrong_user' | 'auth_failed'

export type OAuthCompletion = { ok: true } | { ok: false; reason: OAuthRefusal }

export type OAuthHandOverProvider = 'dropbox' | 'garmin' | 'gravl' | 'oura' | 'strava' | 'wahoo' | 'withings'

/** A repeated parameter arrives as an array, and counts as missing rather than being stringified. */
const single = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

/**
 * Where the callback sends the browser: `page` with `<prefix>_code` and `<prefix>_state`, or with
 * `error` when the sign-in failed, the server has no credentials or the state does not verify.
 * Makes no request to the provider and stores nothing.
 */
export const handOverToPage = async (
  query: unknown,
  { page, prefix }: { page: string; prefix: string },
  checkState: (state: string) => Promise<OAuthRefusal | null>,
): Promise<string> => {
  const params = (typeof query === 'object' && query !== null ? query : {}) as Record<string, unknown>
  const code = single(params.code)
  const state = single(params.state)
  if (params.error !== undefined || !code || !state) return `${page}?error=auth_failed`

  const refusal = await checkState(state)
  if (refusal) return `${page}?error=${refusal}`

  const handOver = new URLSearchParams({ [`${prefix}_code`]: code, [`${prefix}_state`]: state })
  return `${page}?${handOver.toString()}`
}

/** `handOverToPage` for a data source, whose page is `/data-sources/<provider>`. */
export const handOverOAuthCallback = (
  query: unknown,
  provider: OAuthHandOverProvider,
  checkState: (state: string) => Promise<'not_configured' | 'invalid_state' | null>,
): Promise<string> =>
  handOverToPage(query, { page: `/data-sources/${provider}`, prefix: provider }, checkState)
