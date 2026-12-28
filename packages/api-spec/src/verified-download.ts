import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

interface VerifiedDownload {
  path: string
  sha256: string
  /** Tried in order until one sends the file with the checksum. */
  urls: readonly string[]
  fetchUrl?: (url: string) => Promise<Response>
}

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

const storedSha256 = async (path: string): Promise<string | undefined> => {
  try {
    return sha256Of(await readFile(path))
  } catch {
    return undefined
  }
}

/**
 * With the cause, where `fetch` puts why a host could not be reached: an `AggregateError` with a code
 * and no message when the host has several addresses.
 */
const errorText = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error)
  const text = error.message || String((error as NodeJS.ErrnoException).code ?? error.name)
  return error.cause === undefined ? text : `${text} (${errorText(error.cause)})`
}

/** Makes sure the file at `path` has the checksum, fetching it when it is missing or differs. */
export const verifiedDownload = async ({
  fetchUrl = (url) => fetch(url, { signal: AbortSignal.timeout(300_000) }),
  path,
  sha256,
  urls,
}: VerifiedDownload): Promise<void> => {
  if ((await storedSha256(path)) === sha256) return

  const problems: string[] = []
  for (const url of urls) {
    try {
      const response = await fetchUrl(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (sha256Of(bytes) !== sha256) throw new Error(`SHA-256 is ${sha256Of(bytes)}, not ${sha256}`)
      await mkdir(dirname(path), { recursive: true })
      const partial = `${path}.${process.pid}.partial`
      await writeFile(partial, bytes)
      await rename(partial, path)
      return
    } catch (error) {
      problems.push(`${url}: ${errorText(error)}`)
    }
  }
  throw new Error(`Could not download a verified file:\n${problems.join('\n')}`)
}
