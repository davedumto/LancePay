import { describe, expect, it } from 'vitest'
import { extractKeys, extractSchemaBlock, findMissingKeys } from './generate-env-example.mjs'

const SAMPLE_SOURCE = `
const publicEnvSchema = z.object({
  NEXT_PUBLIC_FOO: z.string().optional(),
  NEXT_PUBLIC_BAR: z.string().url().optional(),
})

const serverSecretsEnvSchema = z.object({
  SECRET_ONE: z.string().min(1).optional(),
  SECRET_TWO: z.coerce.number().int().positive().optional(),
})
`

describe('extractSchemaBlock', () => {
  it('extracts the body of the named schema object', () => {
    const block = extractSchemaBlock(SAMPLE_SOURCE, 'publicEnvSchema')
    expect(block).toContain('NEXT_PUBLIC_FOO')
    expect(block).not.toContain('SECRET_ONE')
  })

  it('throws when the schema name is not found', () => {
    expect(() => extractSchemaBlock(SAMPLE_SOURCE, 'doesNotExist')).toThrow()
  })
})

describe('extractKeys', () => {
  it('lists every variable name in a schema block', () => {
    const block = extractSchemaBlock(SAMPLE_SOURCE, 'serverSecretsEnvSchema')
    expect(extractKeys(block)).toEqual(['SECRET_ONE', 'SECRET_TWO'])
  })
})

describe('findMissingKeys', () => {
  it('reports no missing keys when .env.example documents everything', () => {
    const envExample = 'NEXT_PUBLIC_FOO=\nNEXT_PUBLIC_BAR=\nSECRET_ONE=\nSECRET_TWO=\n'
    expect(findMissingKeys(SAMPLE_SOURCE, envExample)).toEqual([])
  })

  it('reports a key missing from .env.example', () => {
    const envExample = 'NEXT_PUBLIC_FOO=\nSECRET_ONE=\nSECRET_TWO=\n'
    expect(findMissingKeys(SAMPLE_SOURCE, envExample)).toEqual(['NEXT_PUBLIC_BAR'])
  })

  it('reports every missing key, not just the first', () => {
    const envExample = 'NEXT_PUBLIC_FOO=\n'
    expect(findMissingKeys(SAMPLE_SOURCE, envExample)).toEqual(['NEXT_PUBLIC_BAR', 'SECRET_ONE', 'SECRET_TWO'])
  })

  it('matches on "KEY=" so a key name that is a substring of another does not false-positive', () => {
    // SECRET_ONE= must not be satisfied by a line that only contains
    // SECRET_ONE_EXTRA= (a different variable with the same prefix).
    const envExample = 'NEXT_PUBLIC_FOO=\nNEXT_PUBLIC_BAR=\nSECRET_ONE_EXTRA=\nSECRET_TWO=\n'
    expect(findMissingKeys(SAMPLE_SOURCE, envExample)).toEqual(['SECRET_ONE'])
  })
})
