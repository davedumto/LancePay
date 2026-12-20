#!/usr/bin/env node
// Fails when a top-level directory is not mentioned in the README
// "Project Structure" section. Keeps the README tree honest as the repo grows.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(new URL('..', import.meta.url).pathname)
const readme = readFileSync(join(root, 'README.md'), 'utf8')

// Extract the fenced block under "## 📁 Project Structure" (or "Project Structure").
const section = readme.match(/#{1,4}[^\n]*Project Structure[^\n]*\n([\s\S]*?)```([\s\S]*?)```/)
if (!section) {
  console.error('check-readme-structure: could not find a Project Structure code block in README.md')
  process.exit(1)
}
const tree = section[2]

const EXCLUDED = new Set(['node_modules', '.git', '.next', '.vercel', 'target', 'dist', 'build'])

const missing = []
for (const entry of readdirSync(root)) {
  if (entry.startsWith('.') || EXCLUDED.has(entry)) continue
  const full = join(root, entry)
  if (!statSync(full).isDirectory()) continue
  // The tree may mention the dir as `name/` or bare `name`.
  if (!new RegExp(`(^|[^\\w])${entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?([^\\w]|$)`).test(tree)) {
    missing.push(entry)
  }
}

if (missing.length) {
  console.error('check-readme-structure: top-level directories missing from README Project Structure:')
  for (const m of missing) console.error(`  - ${m}/`)
  console.error('Update the tree in README.md.')
  process.exit(1)
}
console.log('check-readme-structure: README covers all top-level directories')
