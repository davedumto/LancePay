import { describe, it, expect } from 'vitest'
import { formatPdfCurrency } from '@/lib/pdf'

describe('PDF currency formatting (#2084)', () => {
  it('formats USD amounts with dollar symbol and two decimals', () => {
    expect(formatPdfCurrency('1250.50', 'USD')).toBe('$1,250.50')
  })

  it('formats NGN amounts with naira symbol instead of dollar sign', () => {
    expect(formatPdfCurrency('150000.50', 'NGN')).toBe('₦150,000.50')
  })

  it('preserves full Decimal string precision for large amounts', () => {
    expect(formatPdfCurrency('987654321098765432.19', 'USD')).toBe(
      '$987,654,321,098,765,432.19',
    )
    expect(formatPdfCurrency('987654321098765432.19', 'NGN')).toBe(
      '₦987,654,321,098,765,432.19',
    )
  })
})
