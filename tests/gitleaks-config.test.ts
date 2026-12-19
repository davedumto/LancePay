import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const repoRoot = join(__dirname, '..')
const gitleaksConfig = readFileSync(join(repoRoot, '.gitleaks.toml'), 'utf8')

function extractRuleRegex(config: string, ruleId: string): RegExp {
  const ruleStart = config.indexOf(`id = "${ruleId}"`)
  expect(ruleStart, `rule ${ruleId} missing from .gitleaks.toml`).toBeGreaterThan(-1)
  const nextRule = config.indexOf('[[rules]]', ruleStart + 1)
  const block = config.slice(ruleStart, nextRule === -1 ? undefined : nextRule)
  const match = block.match(/regex\s*=\s*'''(.*?)'''/s)
  expect(match, `regex for ${ruleId} not found`).toBeTruthy()
  return new RegExp(match![1])
}

// 'S' + 55 chars from the Stellar base32 alphabet = 56 chars total.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const sampleSecretKey = 'S' + ALPHABET.repeat(2).slice(0, 55)
const samplePublicKey = 'G' + ALPHABET.repeat(2).slice(0, 55)

describe('gitleaks stellar-secret-key rule', () => {
  const rule = extractRuleRegex(gitleaksConfig, 'stellar-secret-key')

  it('fixture sanity: sample strings have the right shape', () => {
    expect(sampleSecretKey).toHaveLength(56)
    expect(sampleSecretKey.startsWith('S')).toBe(true)
    expect(samplePublicKey.startsWith('G')).toBe(true)
  })

  it('detects a Stellar secret key', () => {
    expect(rule.test(sampleSecretKey)).toBe(true)
  })

  it('detects a key embedded in surrounding text', () => {
    expect(rule.test(`STELLAR_FUNDING_WALLET_SECRET=${sampleSecretKey}`)).toBe(true)
  })

  it('rejects public keys, short strings and placeholders', () => {
    expect(rule.test(samplePublicKey)).toBe(false)
    expect(rule.test('S' + 'A'.repeat(54))).toBe(false) // 55 chars total
    expect(rule.test('SXXXXXXXXXXXXXXXXXXXXXXXX')).toBe(false) // .env.example placeholder
  })

  it('allowlists only documented fixture paths and keeps default rules', () => {
    expect(gitleaksConfig).toContain('useDefault = true')
    expect(gitleaksConfig).toContain('tests/fixtures/')
    expect(gitleaksConfig).toContain('.env')
  })
})
