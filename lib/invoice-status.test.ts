import { describe, expect, it } from 'vitest'
import {
  INVOICE_STATUSES,
  INVOICE_STATUS_TRANSITIONS,
  InvoiceStatusTransitionError,
  assertInvoiceTransition,
  canTransitionInvoice,
  normalizeInvoiceStatus,
} from './invoice-status'

describe('invoice status lifecycle', () => {
  it('covers every declared status in the transition map', () => {
    for (const status of INVOICE_STATUSES) {
      expect(INVOICE_STATUS_TRANSITIONS).toHaveProperty(status)
    }
  })

  it('allows pending -> paid, partially_paid, cancelled, voided, bad_debt', () => {
    for (const to of ['paid', 'partially_paid', 'cancelled', 'voided', 'bad_debt'] as const) {
      expect(canTransitionInvoice('pending', to)).toBe(true)
    }
  })

  it('allows partially_paid -> paid and terminal exits', () => {
    expect(canTransitionInvoice('partially_paid', 'paid')).toBe(true)
    expect(canTransitionInvoice('partially_paid', 'cancelled')).toBe(true)
    expect(canTransitionInvoice('partially_paid', 'pending')).toBe(false)
  })

  it('treats terminal states as final', () => {
    for (const terminal of ['paid', 'cancelled', 'voided', 'bad_debt'] as const) {
      for (const to of INVOICE_STATUSES) {
        expect(canTransitionInvoice(terminal, to)).toBe(to === terminal)
      }
    }
  })

  it('rejects illegal transitions with InvoiceStatusTransitionError', () => {
    expect(() => assertInvoiceTransition('paid', 'pending')).toThrow(
      InvoiceStatusTransitionError,
    )
    expect(() => assertInvoiceTransition('cancelled', 'paid')).toThrow(
      'Illegal invoice status transition: cancelled -> paid',
    )
  })

  it('allows same-status rewrites as idempotent no-ops', () => {
    expect(canTransitionInvoice('paid', 'paid')).toBe(true)
    expect(() => assertInvoiceTransition('voided', 'voided')).not.toThrow()
  })

  it('normalizes legacy spellings', () => {
    expect(normalizeInvoiceStatus('PAID')).toBe('paid')
    expect(normalizeInvoiceStatus('PARTIALLY_PAID')).toBe('partially_paid')
    expect(normalizeInvoiceStatus('Written Off')).toBe('bad_debt')
    // A legacy uppercase PAID invoice can still transition legally.
    expect(canTransitionInvoice('PAID', 'paid')).toBe(true)
    expect(canTransitionInvoice('PARTIALLY_PAID', 'paid')).toBe(true)
  })

  it('assertInvoiceTransition includes context in the error', () => {
    try {
      assertInvoiceTransition('paid', 'cancelled', 'DELETE /api/invoices/[id]')
      expect.unreachable()
    } catch (e) {
      expect((e as Error).message).toContain('DELETE /api/invoices/[id]')
    }
  })
})
