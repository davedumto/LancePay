#!/usr/bin/env node
// Checks that every variable in lib/server-env.ts's publicEnvSchema and
// serverSecretsEnvSchema is documented in .env.example, so the schema and
// the example file can't silently drift apart.
//
// Deliberately does NOT regenerate .env.example wholesale: that file is
// hand-maintained and documents far more than this schema covers (database
// URLs, MoonPay, Cloudinary, etc.) — overwriting it from the schema alone
// would delete all of that. This only checks for missing keys and reports
// them; it never writes to .env.example.
//
// Can't `import` lib/server-env.ts directly: scripts in this repo run under
// plain `node` (see package.json), with no TypeScript loader. Instead this
// parses the two schema object literals out of the source text — brittle to
// a restructuring of server-env.ts, but consistent with the other
// source-scanning scripts here (e.g. check-unused-deps.mjs).
//
// Usage:
//   node scripts/generate-env-example.mjs

import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_ENV_PATH = join(ROOT, 'lib', 'server-env.ts')
const ENV_EXAMPLE_PATH = join(ROOT, '.env.example')

export function extractSchemaBlock(source, schemaName) {
  const re = new RegExp(`const ${schemaName} = z\\.object\\(\\{([\\s\\S]*?)\\n\\}\\)`)
  const match = source.match(re)
  if (!match) throw new Error(`Could not find ${schemaName} in ${SERVER_ENV_PATH}`)
  return match[1]
}

export function extractKeys(blockSource) {
  const fieldRe = /^\s*([A-Z][A-Z0-9_]*)\s*:/gm
  const keys = []
  let match
  while ((match = fieldRe.exec(blockSource))) keys.push(match[1])
  return keys
}

export function findMissingKeys(serverEnvSource, envExampleSource) {
  const publicKeys = extractKeys(extractSchemaBlock(serverEnvSource, 'publicEnvSchema'))
  const serverKeys = extractKeys(extractSchemaBlock(serverEnvSource, 'serverSecretsEnvSchema'))
  return [...publicKeys, ...serverKeys].filter((key) => !envExampleSource.includes(`${key}=`))
}

function main() {
  const serverEnvSource = readFileSync(SERVER_ENV_PATH, 'utf8')
  const envExampleSource = readFileSync(ENV_EXAMPLE_PATH, 'utf8')
  const missing = findMissingKeys(serverEnvSource, envExampleSource)

  if (missing.length > 0) {
    console.error('.env.example is missing documentation for:')
    for (const key of missing) console.error(`  ${key}`)
    process.exit(1)
  }

  console.log('.env.example documents every lib/server-env.ts variable.')
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())
if (isMain) {
  main()
}
