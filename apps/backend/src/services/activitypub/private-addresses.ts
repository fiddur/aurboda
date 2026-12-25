import { assertPublicUrl, SafeFetchError } from '../safe-fetch.ts'

export const federationAllowsPrivateAddresses = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.FEDERATION_ALLOW_PRIVATE_ADDRESSES === 'true'

/** Accounts on this server reach each other over its own address too, so a private one cuts them off. */
export const ownOriginWarning = ({
  allowPrivateAddress,
  origin,
  refused,
}: {
  allowPrivateAddress: boolean
  origin: string
  refused: boolean
}): string | null =>
  refused && !allowPrivateAddress
    ? `⚠️ Follows and posts between accounts on this server are delivered over its own address, ${origin}, ` +
      'which is private here, so they are refused unless FEDERATION_ALLOW_PRIVATE_ADDRESSES=true'
    : null

/** Only a private address counts: a name that does not resolve just now says nothing about the setup. */
const isPrivateOrigin = (origin: string, assertPublic: (url: string) => Promise<void>): Promise<boolean> =>
  assertPublic(origin).then(
    () => false,
    (error: unknown) => error instanceof SafeFetchError && error.code === 'private_address',
  )

export const warnOfRefusedOwnOrigin = async (
  { allowPrivateAddress, origin }: { allowPrivateAddress: boolean; origin: string },
  {
    assertPublic = assertPublicUrl,
    warn = (message) => console.warn(message),
  }: { assertPublic?: (url: string) => Promise<void>; warn?: (message: string) => void } = {},
): Promise<void> => {
  const refused = await isPrivateOrigin(origin, assertPublic)
  const message = ownOriginWarning({ allowPrivateAddress, origin, refused })
  if (message != null) warn(message)
}
