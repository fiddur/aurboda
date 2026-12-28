import { type AndroidApp, androidAppSchema } from '@aurboda/api-spec'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The repository root's `apk/`, which CI fills before the image build; `/app/apk` in the image. */
export const ANDROID_APP_DIR = fileURLToPath(new URL('../../../../apk', import.meta.url))

export interface CarriedAndroidApp {
  app: AndroidApp
  file: string
}

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

const sha256Of = async (file: string): Promise<string> => {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * The Android app in `dir` (`aurboda.apk` and the `version.json` that `android.yml` writes), or null when
 * either file is missing, as in a build from source. Files that cannot be used warn once and give null.
 */
export const readAndroidApp = async (
  dir: string = ANDROID_APP_DIR,
  warn: (message: string) => void = (message) => console.warn(message),
): Promise<CarriedAndroidApp | null> => {
  const file = path.join(dir, 'aurboda.apk')
  try {
    const [{ size }, versionJson] = await Promise.all([
      stat(file),
      readFile(path.join(dir, 'version.json'), 'utf8'),
    ])
    if (size === 0) throw new Error('aurboda.apk is empty')
    const version = JSON.parse(versionJson) as { versionCode?: unknown; versionName?: unknown } | null
    const app = androidAppSchema.parse({
      sha256: await sha256Of(file),
      size_bytes: size,
      version_code: version?.versionCode,
      version_name: version?.versionName,
    })
    return { app, file }
  } catch (error) {
    if (!isMissing(error)) {
      warn(`⚠️ No Android app read from ${dir}: ${error instanceof Error ? error.message : String(error)}`)
    }
    return null
  }
}
