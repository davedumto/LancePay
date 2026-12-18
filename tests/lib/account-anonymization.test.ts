import { readFileSync } from 'fs'
import path from 'path'
import { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ prisma: {} }))

import { anonymizeUser, deletedUserEmail, REDACTED } from '@/lib/account-anonymization'
import { generateSignature, verifySignature } from '@/lib/audit'

// In-memory transaction client. It supports the operators anonymizeUser uses
// and checks every model and field name against the generated Prisma schema, so
// a typo or a renamed column fails here.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>
type Tables = Record<string, Row[]>

const models = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [model.name[0].toLowerCase() + model.name.slice(1), model]),
)

function field(model: string, name: string) {
  const found = models.get(model)?.fields.find((candidate) => candidate.name === name)
  if (!found) throw new Error(`${model}.${name} does not exist in the Prisma schema`)
  return found
}

function fakeClient(tables: Tables) {
  const related = (model: string, name: string, row: Row): Row | null | Row[] => {
    const { type, isList, relationFromFields } = field(model, name)
    const target = type[0].toLowerCase() + type.slice(1)
    if (isList) return (tables[target] ?? []).filter((candidate) => candidate.userId === row.id)
    if (relationFromFields?.length) {
      return (tables[target] ?? []).find((candidate) => candidate.id === row[relationFromFields[0]]) ?? null
    }
    return (tables[target] ?? []).find((candidate) => candidate.userId === row.id) ?? null
  }

  const matches = (model: string, row: Row, where: Row = {}): boolean =>
    Object.entries(where).every(([key, condition]) => {
      if (key === 'OR') return condition.some((branch: Row) => matches(model, row, branch))
      const { kind, type } = field(model, key)
      if (kind === 'object') {
        const target = related(model, key, row) as Row | null
        return target !== null && matches(type[0].toLowerCase() + type.slice(1), target, condition)
      }
      const value = row[key] ?? null
      if (condition === null || typeof condition !== 'object') return value === condition
      if ('in' in condition) return condition.in.includes(value)
      if ('not' in condition) return value !== condition.not
      if (condition.mode === 'insensitive') {
        // As in PostgreSQL ILIKE: "_" matches any single character.
        const pattern = condition.equals.replace(/[.+]/g, '\\$&').replace(/_/g, '.')
        return value !== null && new RegExp(`^${pattern}$`, 'i').test(value)
      }
      throw new Error(`Unsupported filter on ${model}.${key}`)
    })

  const pick = (model: string, row: Row, select: Row): Row =>
    Object.fromEntries(
      Object.entries(select).map(([key, value]) => {
        const { kind, type } = field(model, key)
        if (kind !== 'object') return [key, row[key] ?? null]
        const target = related(model, key, row)
        const name = type[0].toLowerCase() + type.slice(1)
        if (Array.isArray(target)) return [key, target.map((item) => pick(name, item, value.select))]
        return [key, target && pick(name, target, value.select)]
      }),
    )

  const write = (model: string, row: Row, data: Row) => {
    Object.keys(data).forEach((key) => field(model, key))
    Object.assign(row, data)
  }

  return new Proxy({} as Prisma.TransactionClient, {
    get(_target, model: string) {
      if (!models.has(model)) throw new Error(`${model} does not exist in the Prisma schema`)
      const rows = () => (tables[model] ??= [])
      const find = (where: Row) => rows().filter((row) => matches(model, row, where))
      // Evaluate filters even on empty tables, so their field names are checked.
      const check = (where: Row = {}) =>
        Object.entries(where).forEach(([key, value]) =>
          key === 'OR' ? value.forEach(check) : field(model, key))
      return {
        findUnique: async ({ where, select }: Row) => {
          const [row] = find(where)
          return row ? pick(model, row, select) : null
        },
        findMany: async ({ where, select, take, cursor, orderBy }: Row) => {
          check(where)
          let found = find(where)
          if (orderBy) found = found.sort((a, b) => (a.id < b.id ? -1 : 1))
          if (cursor) found = found.filter((row) => row.id > cursor.id)
          return found.slice(0, take).map((row) => pick(model, row, select))
        },
        update: async ({ where, data }: Row) => {
          const [row] = find(where)
          if (!row) throw new Error(`${model} row not found`)
          write(model, row, data)
        },
        updateMany: async ({ where, data }: Row) => {
          check(where)
          Object.keys(data).forEach((key) => field(model, key))
          find(where).forEach((row) => write(model, row, data))
        },
        deleteMany: async ({ where }: Row) => {
          check(where)
          tables[model] = rows().filter((row) => !matches(model, row, where))
        },
      }
    },
  })
}

const ALIAS = deletedUserEmail('ada')
const AT = new Date('2026-12-01T10:00:00.000Z')
const NOW = new Date('2026-12-17T00:00:00.000Z')

function event(id: string, invoiceId: string, actorId: string | null, metadata: Row | null, signature?: string): Row {
  return {
    id, invoiceId, actorId, metadata, eventType: 'invoice.note', createdAt: AT,
    signature: signature ?? generateSignature(invoiceId, 'invoice.note', AT.toISOString(), metadata),
  }
}

const isValid = (row: Row) =>
  verifySignature(row.invoiceId, row.eventType, row.createdAt.toISOString(), row.metadata, row.signature)

describe('anonymizeUser', () => {
  let tables: Tables
  const row = (model: string, id: string) => tables[model].find((candidate) => candidate.id === id)!

  beforeEach(() => {
    tables = {
      user: [
        {
          id: 'ada', privyId: 'privy-ada', email: 'ada_o@example.com', name: 'Ada Obi',
          phone: '+2348012345678', recoveryPhone: '+2348099999999', avatarUrl: 'https://x/a.png',
          twoFactorSecret: 'secret', backupCodes: ['a'],
        },
        { id: 'bob', privyId: 'privy-bob', email: 'bob@example.com', name: 'Bob', phone: '+2347000000000' },
      ],
      invoice: [
        { id: 'issued', userId: 'ada', clientId: 'bob', clientEmail: 'bob@example.com', clientName: 'Bob', amount: '150.00', status: 'paid' },
        { id: 'received', userId: 'bob', clientId: 'ada', clientEmail: 'ada_o@example.com', clientName: 'Ada Obi', amount: '90.00', status: 'paid' },
        { id: 'unlinked', userId: 'bob', clientId: null, clientEmail: 'Ada_O@Example.com', clientName: 'Ada', amount: '10.00', status: 'paid' },
        { id: 'lookalike', userId: 'bob', clientId: null, clientEmail: 'adaxo@example.com', clientName: 'Other', amount: '20.00', status: 'paid' },
      ],
      bankAccount: [
        { id: 'bank-ada', userId: 'ada', bankName: 'GTB', bankCode: '058', accountNumber: '0123456789', accountName: 'ADA OBI', nickname: 'Main', isVerified: true },
        { id: 'bank-bob', userId: 'bob', bankName: 'GTB', bankCode: '058', accountNumber: '9876543210', accountName: 'BOB' },
      ],
      virtualAccount: [{ id: 'va-1', userId: 'ada', accountNumber: '5555555555', accountName: 'ADA OBI', providerRef: 'ref', status: 'active' }],
      transaction: [{ id: 'tx-1', userId: 'ada', amount: '150.00', bankAccountId: 'bank-ada', txHash: 'hash' }],
      wallet: [{ id: 'wallet-1', userId: 'ada', address: 'GADA' }],
      contact: [{ id: 'c-ada', userId: 'ada' }, { id: 'c-bob', userId: 'bob' }],
      apiKey: [{ id: 'key-ada', userId: 'ada' }],
      disputeMessage: [{ id: 'dm-1', senderEmail: 'ada_o@example.com', message: 'hi' }, { id: 'dm-2', senderEmail: 'bob@example.com', message: 'yo' }],
      kycApplication: [{ id: 'kyc-1', userId: 'ada', fullName: 'Ada Obi' }],
      auditEvent: [
        event('e1', 'issued', 'ada', { ip: '10.0.0.1', userAgent: 'Firefox', amount: '150.00' }),
        event('e2', 'issued', 'ada', { amount: '150.00' }),
        event('e3', 'issued', 'bob', { ip: '10.0.0.2', note: 'Call Ada_O@example.com or +2348012345678, acct 0123456789', clientName: 'Ada Obi' }),
        event('e4', 'issued', null, { ip: '10.0.0.3' }),
        event('e5', 'received', null, { ip: '10.0.0.4' }),
        event('e6', 'issued', 'ada', { ip: '10.0.0.5', amount: '9.00' }, 'f'.repeat(64)),
        event('e7', 'lookalike', 'bob', { ip: '10.0.0.6' }),
      ],
    }
  })

  const run = () => anonymizeUser(fakeClient(tables), 'ada', NOW)

  it('replaces the name, email, phone and login on the user row', async () => {
    await run()
    expect(row('user', 'ada')).toMatchObject({
      privyId: 'deleted:ada', email: ALIAS, name: 'Deleted user', phone: null, recoveryPhone: null,
      avatarUrl: null, twoFactorSecret: null, backupCodes: [],
    })
    expect(row('user', 'bob')).toMatchObject({ email: 'bob@example.com', name: 'Bob', phone: '+2347000000000' })
  })

  it('replaces bank details but keeps the rows transactions point to', async () => {
    const transaction = structuredClone(tables.transaction)
    await run()
    expect(row('bankAccount', 'bank-ada')).toMatchObject({
      bankName: 'GTB', accountNumber: REDACTED, accountName: 'Deleted user', nickname: null, isVerified: false,
    })
    expect(row('bankAccount', 'bank-bob').accountNumber).toBe('9876543210')
    expect(row('virtualAccount', 'va-1').accountNumber).toMatch(/^DEL[0-9a-f]{17}$/)
    expect(row('virtualAccount', 'va-1')).toMatchObject({ accountName: 'Deleted user', status: 'closed' })
    expect(row('wallet', 'wallet-1').address).toBe('deleted:ada')
    expect(tables.transaction).toEqual(transaction)
  })

  it('keeps invoices queryable by their counterparties with amounts intact', async () => {
    const before = structuredClone(tables.invoice)
    await run()
    const client = fakeClient(tables)
    const select = { id: true, amount: true }

    // Bob as the client of the deleted issuer, by link and by email
    for (const where of [{ clientId: 'bob' }, { clientEmail: 'bob@example.com' }]) {
      expect(await client.invoice.findMany({ where, select })).toEqual([{ id: 'issued', amount: '150.00' }])
    }
    expect(row('invoice', 'issued')).toEqual(before[0])

    // Bob as the issuer who billed the deleted user
    expect(await client.invoice.findMany({ where: { userId: 'bob' }, select })).toHaveLength(3)
    expect(row('invoice', 'received')).toEqual({ ...before[1], clientEmail: ALIAS, clientName: 'Deleted user' })
  })

  it('matches the email in any case but not a lookalike that ILIKE would match', async () => {
    const lookalike = structuredClone(row('invoice', 'lookalike'))
    const auditRow = structuredClone(row('auditEvent', 'e7'))
    await run()
    expect(row('invoice', 'unlinked')).toMatchObject({ clientEmail: ALIAS, clientName: 'Deleted user' })
    expect(row('invoice', 'lookalike')).toEqual(lookalike)
    expect(row('auditEvent', 'e7')).toEqual(auditRow)
  })

  it('redacts audit metadata and re-signs it so it still verifies', async () => {
    const original = row('auditEvent', 'e1').signature
    await run()
    const own = row('auditEvent', 'e1')
    expect(own.metadata).toEqual({
      ip: REDACTED, userAgent: REDACTED, amount: '150.00',
      anonymization: { at: NOW.toISOString(), resigned: true, previousSignature: original },
    })
    expect(isValid(own)).toBe(true)

    // Someone else's event: their IP stays, the deleted user's identifiers go.
    const mention = row('auditEvent', 'e3')
    expect(mention.metadata).toMatchObject({
      ip: '10.0.0.2', note: `Call ${ALIAS} or ${REDACTED}, acct ${REDACTED}`, clientName: 'Deleted user',
    })
    expect(isValid(mention)).toBe(true)
  })

  it('treats anonymous visits as the user\'s own only on invoices billed to them', async () => {
    await run()
    expect(row('auditEvent', 'e4').metadata).toEqual({ ip: '10.0.0.3' })
    expect(row('auditEvent', 'e5').metadata.ip).toBe(REDACTED)
  })

  it('leaves events without personal data untouched', async () => {
    const before = structuredClone(row('auditEvent', 'e2'))
    await run()
    expect(row('auditEvent', 'e2')).toEqual(before)
    expect(isValid(row('auditEvent', 'e2'))).toBe(true)
  })

  it('does not turn a tampered event into a valid one', async () => {
    const summary = await run()
    const tampered = row('auditEvent', 'e6')
    expect(tampered.metadata).toMatchObject({ ip: REDACTED, anonymization: { resigned: false } })
    expect(tampered.signature).toBe('f'.repeat(64))
    expect(isValid(tampered)).toBe(false)
    expect(summary).toEqual({ auditEventsRedacted: 4, auditEventsUnverifiable: 1 })
  })

  it('deletes personal rows, keeps compliance rows and leaves other users alone', async () => {
    await run()
    expect(tables.contact.map((contact) => contact.id)).toEqual(['c-bob'])
    expect(tables.apiKey).toEqual([])
    expect(row('kycApplication', 'kyc-1').fullName).toBe('Ada Obi')
    expect(tables.disputeMessage.map((message) => message.senderEmail)).toEqual([ALIAS, 'bob@example.com'])
  })

  it('changes nothing when run a second time', async () => {
    await run()
    const after = structuredClone(tables)
    expect(await run()).toEqual({ auditEventsRedacted: 0, auditEventsUnverifiable: 0 })
    expect(tables).toEqual(after)
  })

  it('fails for an unknown user', async () => {
    await expect(anonymizeUser(fakeClient(tables), 'ghost', NOW)).rejects.toThrow('not found')
  })
})

it('the policy document covers every model related to User', () => {
  const policy = readFileSync(path.resolve(__dirname, '../../docs/account-anonymization-policy.md'), 'utf8')
  const missing = Prisma.dmmf.datamodel.models
    .filter((model) => model.name === 'User' || model.fields.some((candidate) => candidate.type === 'User'))
    .map((model) => model.name)
    .filter((name) => !policy.includes(`\`${name}\``))
  expect(missing).toEqual([])
})
