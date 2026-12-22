import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CURRENCY_OPTIONS,
  CURRENCY_REGISTRY,
  SUPPORTED_CURRENCIES,
  SUPPORTED_INVOICE_CURRENCIES,
  formatCurrencyAmount,
  getCurrencyDefinition,
  isRegisteredCurrency,
  isSettlementSupported,
  normalizeInvoiceCurrency,
} from '@/lib/invoice-currency'

describe('currency registry (lib/invoice-currency)', () => {
  it('contains every currency default used in prisma/schema.prisma', () => {
    const schemaPath = path.resolve(process.cwd(), 'prisma/schema.prisma')
    const schema = fs.readFileSync(schemaPath, 'utf8')

    const currencyFieldPattern =
      /\b(?:currency|homeCurrency|asset|assetCode)\s+String\b[^\n]*@default\("([A-Z0-9]+)"\)/g
    const schemaCurrencies = new Set<string>()
    for (const match of schema.matchAll(currencyFieldPattern)) {
      schemaCurrencies.add(match[1])
    }

    expect(schemaCurrencies.size).toBeGreaterThan(0)
    for (const code of schemaCurrencies) {
      expect(
        isRegisteredCurrency(code),
        `Schema currency "${code}" must exist in CURRENCY_REGISTRY`,
      ).toBe(true)
    }
  })

  it('defines code, symbol, decimals, and settlementSupported for every entry', () => {
    expect(CURRENCY_OPTIONS.length).toBe(SUPPORTED_CURRENCIES.length)
    for (const entry of CURRENCY_OPTIONS) {
      expect(entry.code).toMatch(/^[A-Z]{3,5}$/)
      expect(entry.symbol.length).toBeGreaterThan(0)
      expect(Number.isInteger(entry.decimals)).toBe(true)
      expect(entry.decimals).toBeGreaterThanOrEqual(0)
      expect(typeof entry.settlementSupported).toBe('boolean')
      expect(CURRENCY_REGISTRY[entry.code as keyof typeof CURRENCY_REGISTRY]).toEqual(entry)
    }
  })

  it('keeps SUPPORTED_INVOICE_CURRENCIES aligned with settlementSupported entries', () => {
    const settlementCodes = CURRENCY_OPTIONS.filter((c) => c.settlementSupported).map(
      (c) => c.code,
    )
    expect([...SUPPORTED_INVOICE_CURRENCIES]).toEqual(settlementCodes)
    expect(isSettlementSupported('USD')).toBe(true)
    expect(isSettlementSupported('NGN')).toBe(false)
    expect(isSettlementSupported('UNKNOWN')).toBe(false)
  })

  it('looks up currency definitions case-insensitively and rejects invalid inputs', () => {
    expect(getCurrencyDefinition('usd')).toEqual(CURRENCY_REGISTRY.USD)
    expect(getCurrencyDefinition(' ngn ')).toEqual(CURRENCY_REGISTRY.NGN)
    expect(getCurrencyDefinition('INVALID')).toBeNull()
    expect(getCurrencyDefinition(null)).toBeNull()
    expect(getCurrencyDefinition(123)).toBeNull()
  })

  it('normalizes supported invoice currencies and rejects unsupported ones', () => {
    expect(normalizeInvoiceCurrency(' usd ')).toBe('USD')
    expect(normalizeInvoiceCurrency('NGN')).toBeNull()
    expect(normalizeInvoiceCurrency(undefined)).toBeNull()
  })

  it('formats currency amounts using registry symbol and decimal precision', () => {
    expect(formatCurrencyAmount(1234.5, 'USD')).toBe('$1,234.50')
    expect(formatCurrencyAmount(1500, 'JPY')).toBe('¥1,500')
    expect(formatCurrencyAmount(42.1, 'USDC')).toBe('42.10 USDC')
    expect(formatCurrencyAmount(10, 'UNKNOWN')).toBe('UNKNOWN10.00')
  })
})
