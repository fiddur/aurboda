import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

import { verifiedDownload } from './verified-download.ts'

/** Another version changes the generated Kotlin models. */
const VERSION = '7.19.0'
const SHA256 = '3d8140c691410e0004b1bb9b1e431c1293734830f30d6d5922f8e5dbf2e42e19'

const JAR = `openapi-generator-cli-${VERSION}.jar`
const MAVEN_PATH = `org/openapitools/openapi-generator-cli/${VERSION}/${JAR}`
/** Maven Central rate-limits shared addresses such as CI runners', so Google's mirror of it is second. */
const REPOSITORIES = [
  'https://repo1.maven.org/maven2',
  'https://maven-central.storage-download.googleapis.com/maven2',
]

const path = join(import.meta.dirname, '../node_modules/.cache/openapi-generator', JAR)
await verifiedDownload({ path, sha256: SHA256, urls: REPOSITORIES.map((base) => `${base}/${MAVEN_PATH}`) })

const { error, status } = spawnSync('java', ['-jar', path, ...process.argv.slice(2)], { stdio: 'inherit' })
if (error) throw error
process.exitCode = status ?? 1
