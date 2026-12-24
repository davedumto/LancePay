'use client'

import { useId } from 'react'
import {
  CURRENCY_OPTIONS,
  getCurrencyDefinition,
  type CurrencyCode,
} from '@/lib/invoice-currency'

/**
 * Payment Amount Input Contract
 *
 * 1. Decimal separators:
 *    - Accepts `.` as the canonical decimal separator and normalizes a single
 *      locale comma `,` to `.` (e.g. `"12,50"` -> `"12.50"`).
 *    - Rejects inputs containing multiple decimal separators (`"12.34.56"` or
 *      `"12,34.56"`).
 * 2. Max digits:
 *    - Integer part is capped at `maxIntegerDigits` (default `8`, matching
 *      `DECIMAL(10, 2)` / 99,999,999.99).
 *    - Fractional digits are capped at the active currency's `decimals` from
 *      `CURRENCY_REGISTRY` (e.g. `2` for `USD`, `0` for `JPY`, `7` for `XLM`).
 * 3. Negative & non-numeric input:
 *    - Negative values (leading `-`) are rejected with an explicit validation
 *      error (`"Amount cannot be negative"`).
 *    - Non-numeric characters are rejected with `"Enter a valid numeric amount"`.
 * 4. Currency switching:
 *    - Switching currencies immediately re-validates the current input against
 *      the new currency's `decimals` limit (e.g. switching from `USD` to `JPY`
 *      flags `"10.50"` as invalid because `JPY` allows 0 decimal places).
 * 5. Accessibility:
 *    - `<input>` is associated with a `<label>` via `htmlFor`/`id`, sets
 *      `aria-invalid` when an error is active, links `aria-describedby` to
 *      the error element, and renders errors inside `role="alert"`.
 */

export const DEFAULT_MAX_INTEGER_DIGITS = 8

export interface ValidateAmountOptions {
  currency: string
  maxIntegerDigits?: number
  allowEmpty?: boolean
}

/** Normalizes a single comma decimal separator to a period. */
export function normalizeAmountInput(raw: string): string {
  const trimmed = raw.trim()
  // Only convert `,` when there is a single comma and no period, so ambiguous
  // mixed separators like `12,34.56` are caught by validation.
  const commaCount = (trimmed.match(/,/g) ?? []).length
  if (commaCount === 1 && !trimmed.includes('.')) {
    return trimmed.replace(',', '.')
  }
  return trimmed
}

/** Validates a payment amount string against currency and digit constraints. */
export function validatePaymentAmount(
  raw: string,
  options: ValidateAmountOptions,
): string | null {
  const {
    currency,
    maxIntegerDigits = DEFAULT_MAX_INTEGER_DIGITS,
    allowEmpty = true,
  } = options

  const normalized = normalizeAmountInput(raw)
  if (!normalized) {
    return allowEmpty ? null : 'Amount is required'
  }

  if (normalized.startsWith('-')) {
    return 'Amount cannot be negative'
  }

  const separatorMatches = normalized.match(/[.,]/g) ?? []
  if (separatorMatches.length > 1) {
    return 'Enter only one decimal separator'
  }

  if (!/^\d+(?:\.\d*)?$/.test(normalized)) {
    return 'Enter a valid numeric amount'
  }

  const [integerPart, fractionalPart = ''] = normalized.split('.')
  if (integerPart.length > maxIntegerDigits) {
    return `Amount cannot exceed ${maxIntegerDigits} integer digits`
  }

  const maxDecimals = getCurrencyDefinition(currency)?.decimals ?? 2
  if (maxDecimals === 0 && normalized.includes('.')) {
    return `${currency.toUpperCase()} does not support decimal places`
  }
  if (fractionalPart.length > maxDecimals) {
    return `Maximum ${maxDecimals} decimal places allowed for ${currency.toUpperCase()}`
  }

  const numeric = Number(normalized)
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 'Amount must be greater than zero'
  }

  return null
}

export interface PaymentAmountInputProps {
  value: string
  onChange: (value: string) => void
  currency: string
  onCurrencyChange?: (currency: CurrencyCode) => void
  currencies?: readonly CurrencyCode[]
  label?: string
  id?: string
  maxIntegerDigits?: number
  required?: boolean
  disabled?: boolean
  error?: string | null
  placeholder?: string
}

export function PaymentAmountInput({
  value,
  onChange,
  currency,
  onCurrencyChange,
  currencies,
  label = 'Payment amount',
  id,
  maxIntegerDigits = DEFAULT_MAX_INTEGER_DIGITS,
  required = false,
  disabled = false,
  error,
  placeholder,
}: PaymentAmountInputProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const errorId = `${inputId}-error`
  const currencyId = `${inputId}-currency`

  const currencyDef = getCurrencyDefinition(currency)
  const symbol = currencyDef?.symbol ?? currency
  const decimals = currencyDef?.decimals ?? 2
  const computedPlaceholder =
    placeholder ?? (decimals === 0 ? '0' : `0.${'0'.repeat(Math.min(decimals, 2))}`)

  const validationError = validatePaymentAmount(value, {
    currency,
    maxIntegerDigits,
    allowEmpty: !required,
  })
  const activeError = error ?? (value.trim() !== '' ? validationError : null)

  const selectableCurrencies = currencies
    ? CURRENCY_OPTIONS.filter((c) => currencies.includes(c.code as CurrencyCode))
    : CURRENCY_OPTIONS

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChange(normalizeAmountInput(e.target.value))
  }

  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block text-sm font-medium text-brand-black">
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>

      <div className="flex items-stretch gap-2">
        <div className="relative flex flex-1 items-center">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-3 text-sm font-medium text-gray-500"
          >
            {symbol}
          </span>
          <input
            id={inputId}
            type="text"
            inputMode="decimal"
            value={value}
            onChange={handleInputChange}
            disabled={disabled}
            required={required}
            placeholder={computedPlaceholder}
            aria-invalid={Boolean(activeError)}
            aria-describedby={activeError ? errorId : undefined}
            className="w-full rounded-lg border border-brand-border py-2.5 pl-10 pr-3 text-sm outline-none focus:border-brand-black disabled:opacity-50"
          />
        </div>

        {onCurrencyChange && (
          <select
            id={currencyId}
            aria-label="Currency"
            value={currency}
            disabled={disabled}
            onChange={(e) => onCurrencyChange(e.target.value as CurrencyCode)}
            className="rounded-lg border border-brand-border bg-white px-3 py-2.5 text-sm outline-none focus:border-brand-black disabled:opacity-50"
          >
            {selectableCurrencies.map((c) => (
              <option key={c.code} value={c.code}>
                {c.code}
              </option>
            ))}
          </select>
        )}
      </div>

      {activeError && (
        <p id={errorId} role="alert" className="text-xs text-red-600">
          {activeError}
        </p>
      )}
    </div>
  )
}
