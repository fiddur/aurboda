/** Generates the OpenAPI 3.1 specification from the Zod schemas: pnpm generate:openapi */

import * as fs from 'node:fs'
import * as yaml from 'yaml'

import { openApiDocument } from './openapi-document.ts'
import { kotlinOpenApiDocument } from './openapi-kotlin-filter.ts'

fs.mkdirSync('./generated', { recursive: true })
fs.writeFileSync('./generated/openapi.yaml', yaml.stringify(openApiDocument))
fs.writeFileSync('./generated/openapi.json', JSON.stringify(openApiDocument, null, 2))
fs.writeFileSync('./generated/openapi.kotlin.yaml', yaml.stringify(kotlinOpenApiDocument(openApiDocument)))

console.info('Generated OpenAPI specification:')
console.info('  - generated/openapi.yaml')
console.info('  - generated/openapi.json')
console.info('  - generated/openapi.kotlin.yaml (without the feed, for the Kotlin models)')
