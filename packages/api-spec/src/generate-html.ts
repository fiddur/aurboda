import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apiDocsHtml } from './api-docs-html.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const generatedDir = join(__dirname, '..', 'generated')

if (!existsSync(generatedDir)) {
  mkdirSync(generatedDir, { recursive: true })
}

const openapiJson = readFileSync(join(generatedDir, 'openapi.json'), 'utf-8')
writeFileSync(join(generatedDir, 'api-docs.html'), apiDocsHtml(openapiJson))
console.info('Generated API documentation: generated/api-docs.html')
