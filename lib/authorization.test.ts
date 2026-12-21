import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({
  prisma: {
    invoice: { findUnique: vi.fn() },
    invoiceCollaborator: { findFirst: vi.fn() },
  },
}))

import { prisma } from '@/lib/db'
import {
  isAdmin,
  isInvoiceTeamMember,
  isOwnerOrAdmin,
  isResourceOwner,
} from './authorization'

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.ADMIN_EMAILS
})

describe('isResourceOwner', () => {
  it('is true when the resource userId matches', () => {
    expect(isResourceOwner({ userId: 'user-1' }, 'user-1')).toBe(true)
  })

  it('is false when the resource userId differs', () => {
    expect(isResourceOwner({ userId: 'user-1' }, 'user-2')).toBe(false)
  })

  it('is false for a null or undefined resource (e.g. a failed lookup)', () => {
    expect(isResourceOwner(null, 'user-1')).toBe(false)
    expect(isResourceOwner(undefined, 'user-1')).toBe(false)
  })
})

describe('isInvoiceTeamMember', () => {
  it('is true when a matching InvoiceCollaborator row exists', async () => {
    vi.mocked(prisma.invoiceCollaborator.findFirst).mockResolvedValue({ id: 'collab-1' } as any)
    expect(await isInvoiceTeamMember('invoice-1', 'user-1')).toBe(true)
    expect(prisma.invoiceCollaborator.findFirst).toHaveBeenCalledWith({
      where: { invoiceId: 'invoice-1', subContractorId: 'user-1' },
      select: { id: true },
    })
  })

  it('is false when no matching row exists', async () => {
    vi.mocked(prisma.invoiceCollaborator.findFirst).mockResolvedValue(null)
    expect(await isInvoiceTeamMember('invoice-1', 'user-1')).toBe(false)
  })
})

describe('isOwnerOrAdmin', () => {
  it('is true for the resource owner, even without an admin role', () => {
    expect(isOwnerOrAdmin({ userId: 'user-1' }, { id: 'user-1', role: 'freelancer' })).toBe(true)
  })

  it('is true for an admin acting on someone else\'s resource', () => {
    expect(isOwnerOrAdmin({ userId: 'user-1' }, { id: 'admin-1', role: 'admin' })).toBe(true)
  })

  it('is false for a non-owner, non-admin actor', () => {
    expect(isOwnerOrAdmin({ userId: 'user-1' }, { id: 'user-2', role: 'freelancer' })).toBe(false)
  })

  it('is false for a null resource when the actor is not an admin', () => {
    expect(isOwnerOrAdmin(null, { id: 'user-1', role: 'freelancer' })).toBe(false)
  })

  it('falls back to the ADMIN_EMAILS break-glass list when role is unset', () => {
    process.env.ADMIN_EMAILS = 'ops@lancepay.test'
    expect(
      isOwnerOrAdmin({ userId: 'user-1' }, { id: 'user-2', email: 'ops@lancepay.test' }),
    ).toBe(true)
  })
})

describe('isAdmin (sanity check used by isOwnerOrAdmin)', () => {
  it('treats admin/superadmin/super_admin roles as admin', () => {
    expect(isAdmin({ role: 'admin' })).toBe(true)
    expect(isAdmin({ role: 'superadmin' })).toBe(true)
    expect(isAdmin({ role: 'super_admin' })).toBe(true)
    expect(isAdmin({ role: 'freelancer' })).toBe(false)
  })
})
