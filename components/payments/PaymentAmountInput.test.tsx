// @vitest-environment jsdom
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import axe from 'axe-core'
import {
  PaymentAmountInput,
  normalizeAmountInput,
  validatePaymentAmount,
} from '@/components/payments/PaymentAmountInput'
import type { CurrencyCode } from '@/lib/invoice-currency'

function ControlledAmountInput({
  initialValue = '',
  initialCurrency = 'USD',
  onCurrencyChange,
}: {
  initialValue?: string
  initialCurrency?: CurrencyCode
  onCurrencyChange?: (c: CurrencyCode) => void
}) {
  const [value, setValue] = useState(initialValue)
  const [currency, setCurrency] = useState<CurrencyCode>(initialCurrency)

  return (
    <PaymentAmountInput
      value={value}
      onChange={setValue}
      currency={currency}
      onCurrencyChange={(next) => {
        setCurrency(next)
        onCurrencyChange?.(next)
      }}
    />
  )
}

describe('PaymentAmountInput', () => {
  describe('decimal separators', () => {
    it('accepts standard dot decimal values without error', () => {
      render(<ControlledAmountInput />)
      const input = screen.getByLabelText(/payment amount/i)

      fireEvent.change(input, { target: { value: '125.50' } })

      expect(input).toHaveValue('125.50')
      expect(input).toHaveAttribute('aria-invalid', 'false')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('normalizes a single comma decimal separator to a dot', () => {
      const onChange = vi.fn()
      render(<PaymentAmountInput value="" onChange={onChange} currency="EUR" />)
      const input = screen.getByLabelText(/payment amount/i)

      fireEvent.change(input, { target: { value: '42,75' } })

      expect(onChange).toHaveBeenCalledWith('42.75')
      expect(normalizeAmountInput('42,75')).toBe('42.75')
    })

    it('rejects inputs with multiple decimal separators', () => {
      render(<ControlledAmountInput />)
      const input = screen.getByLabelText(/payment amount/i)

      fireEvent.change(input, { target: { value: '12.34.56' } })

      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByRole('alert')).toHaveTextContent(/only one decimal separator/i)
    })
  })

  describe('max digits and negative input', () => {
    it('rejects negative amounts with an accessible error message', () => {
      render(<ControlledAmountInput />)
      const input = screen.getByLabelText(/payment amount/i)

      fireEvent.change(input, { target: { value: '-25.00' } })

      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByRole('alert')).toHaveTextContent(/cannot be negative/i)
    })

    it('rejects amounts exceeding max integer digits', () => {
      render(<ControlledAmountInput />)
      const input = screen.getByLabelText(/payment amount/i)

      fireEvent.change(input, { target: { value: '123456789' } })

      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByRole('alert')).toHaveTextContent(/cannot exceed 8 integer digits/i)
    })

    it('rejects fractional digits exceeding the currency decimal precision', () => {
      render(<ControlledAmountInput initialCurrency="USD" />)
      const input = screen.getByLabelText(/payment amount/i)

      fireEvent.change(input, { target: { value: '10.123' } })

      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByRole('alert')).toHaveTextContent(/maximum 2 decimal places allowed for USD/i)
    })

    it('rejects zero and non-numeric input', () => {
      expect(validatePaymentAmount('0', { currency: 'USD' })).toMatch(/greater than zero/i)
      expect(validatePaymentAmount('abc', { currency: 'USD' })).toMatch(/valid numeric amount/i)
    })
  })

  describe('currency switching', () => {
    it('updates currency symbol and re-validates decimal rules when switching currencies', () => {
      const onCurrencyChange = vi.fn()
      render(
        <ControlledAmountInput
          initialValue="100.50"
          initialCurrency="USD"
          onCurrencyChange={onCurrencyChange}
        />,
      )

      const input = screen.getByLabelText(/payment amount/i)
      const select = screen.getByLabelText(/currency/i)

      expect(input).toHaveAttribute('aria-invalid', 'false')

      // Switch to JPY (0 decimals) — existing ".50" becomes invalid
      fireEvent.change(select, { target: { value: 'JPY' } })
      expect(onCurrencyChange).toHaveBeenCalledWith('JPY')
      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByRole('alert')).toHaveTextContent(/JPY does not support decimal places/i)

      // Switch to XLM (7 decimals) — ".50" is valid again
      fireEvent.change(select, { target: { value: 'XLM' } })
      expect(input).toHaveAttribute('aria-invalid', 'false')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  describe('accessibility labels and error messages', () => {
    it('associates label, aria-invalid, and aria-describedby with the error alert', () => {
      render(
        <PaymentAmountInput
          value="10"
          onChange={vi.fn()}
          currency="USD"
          label="Invoice amount"
          error="Exceeds available balance"
        />,
      )

      const input = screen.getByLabelText(/invoice amount/i)
      const alert = screen.getByRole('alert')

      expect(input).toHaveAttribute('aria-invalid', 'true')
      expect(input).toHaveAttribute('aria-describedby', alert.id)
      expect(alert).toHaveTextContent('Exceeds available balance')
    })

    it('has no axe accessibility violations in valid and error states', async () => {
      const { container, rerender } = render(
        <PaymentAmountInput
          value="50.00"
          onChange={vi.fn()}
          currency="USD"
          onCurrencyChange={vi.fn()}
        />,
      )

      const validResults = await axe.run(container, { resultTypes: ['violations'] })
      expect(validResults.violations).toEqual([])

      rerender(
        <PaymentAmountInput
          value="-5"
          onChange={vi.fn()}
          currency="USD"
          onCurrencyChange={vi.fn()}
        />,
      )

      const errorResults = await axe.run(container, { resultTypes: ['violations'] })
      expect(errorResults.violations).toEqual([])
    })
  })
})
