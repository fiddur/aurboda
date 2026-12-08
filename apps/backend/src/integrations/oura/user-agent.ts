import { appVersion } from '../../services/app-version.ts'

/** Oura answers a request without a `User-Agent` naming the application with a 403. */
export const ouraUserAgent = (): string => `Aurboda/${appVersion()}`
