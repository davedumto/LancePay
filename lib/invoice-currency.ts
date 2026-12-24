/**
 * Single Currency Registry
 *
 * Central source of truth for currency metadata, formatting, validation, and
 * UI selectors across LancePay.
 *
 * ## How to add a currency
 * 1. Add a new entry to `CURRENCY_REGISTRY` below with:
 *    - `code`: Uppercase ISO-4217 or Stellar asset code (e.g. `'CHF'`).
 *    - `symbol`: Display symbol used by UI formatters (e.g. `'CHF'`).
 *    - `decimals`: Standard display/input decimal precision (e.g. `2`, or `0` for `JPY`).
 *    - `settlementSupported`: Set to `true` only once invoice creation and
 *      on-chain/bank settlement support that currency end-to-end.
 * 2. If `settlementSupported` is `true`, add the code to
 *    `SUPPORTED_INVOICE_CURRENCIES` so Zod schemas (`createInvoiceSchema`)
 *    accept it for invoice creation.
 * 3. Run the currency registry tests (`tests/lib/invoice-currency.test.ts`) to
 *    verify schema alignment, formatting, and validation.
 */

export interface CurrencyDefinition {
  code: string
  symbol: string
  decimals: number
  settlementSupported: boolean
}

export const CURRENCY_REGISTRY = {
  USD: { code: 'USD', symbol: '$', decimals: 2, settlementSupported: true },
  USDC: { code: 'USDC', symbol: 'USDC', decimals: 2, settlementSupported: false },
  XLM: { code: 'XLM', symbol: 'XLM', decimals: 7, settlementSupported: false },
  EUR: { code: 'EUR', symbol: '€', decimals: 2, settlementSupported: false },
  GBP: { code: 'GBP', symbol: '£', decimals: 2, settlementSupported: false },
  NGN: { code: 'NGN', symbol: '₦', decimals: 2, settlementSupported: false },
  CAD: { code: 'CAD', symbol: 'CA$', decimals: 2, settlementSupported: false },
  AUD: { code: 'AUD', symbol: 'A$', decimals: 2, settlementSupported: false },
  JPY: { code: 'JPY', symbol: '¥', decimals: 0, settlementSupported: false },
  KES: { code: 'KES', symbol: 'KSh', decimals: 2, settlementSupported: false },
  GHS: { code: 'GHS', symbol: 'GH₵', decimals: 2, settlementSupported: false },
} as const satisfies Record<string, CurrencyDefinition>

export type CurrencyCode = keyof typeof CURRENCY_REGISTRY

export const SUPPORTED_CURRENCIES = Object.keys(CURRENCY_REGISTRY) as [
  CurrencyCode,
  ...CurrencyCode[],
]

export const CURRENCY_OPTIONS: readonly CurrencyDefinition[] = Object.values(CURRENCY_REGISTRY)

export const SUPPORTED_INVOICE_CURRENCIES = ['USD'] as const

export type SupportedInvoiceCurrency = (typeof SUPPORTED_INVOICE_CURRENCIES)[number]

/** Returns the registry entry for a currency code (case-insensitive), or null if unregistered. */
export function getCurrencyDefinition(currency: unknown): CurrencyDefinition | null {
  if (typeof currency !== 'string') return null
  const upper = currency.trim().toUpperCase()
  if (upper in CURRENCY_REGISTRY) {
    return CURRENCY_REGISTRY[upper as CurrencyCode]
  }
  return null
}

/** Type guard checking whether a value is a registered currency code. */
export function isRegisteredCurrency(currency: unknown): currency is CurrencyCode {
  return getCurrencyDefinition(currency) !== null
}

/** Returns true if the currency is registered and enabled for invoice settlement. */
export function isSettlementSupported(currency: unknown): boolean {
  return getCurrencyDefinition(currency)?.settlementSupported ?? false
}

export function normalizeInvoiceCurrency(currency: unknown): SupportedInvoiceCurrency | null {
  if (typeof currency !== 'string') return null
  const upper = currency.trim().toUpperCase()
  return (SUPPORTED_INVOICE_CURRENCIES as readonly string[]).includes(upper)
    ? (upper as SupportedInvoiceCurrency)
    : null
}

/** Formats a numeric amount using the currency registry's symbol and decimal precision. */
export function formatCurrencyAmount(amount: number, currency: string): string {
  const def = getCurrencyDefinition(currency)
  const decimals = def?.decimals ?? 2
  const symbol = def?.symbol ?? currency
  const formatted = amount.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })
  // Crypto/ticker symbols with multi-letter codes look cleaner as a suffix.
  if (def && def.symbol === def.code) {
    return `${formatted} ${symbol}`
  }
  return `${symbol}${formatted}`
}
