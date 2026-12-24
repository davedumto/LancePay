import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { describe, expect, it, vi, beforeEach } from 'vitest'

const auditEventCreate = vi.fn()
vi.mock('@/lib/db', () => ({ prisma: { auditEvent: { create: (...args: any[]) => auditEventCreate(...args) } } }))

import {
  AUDIT_ACTIONS,
  isKnownAuditAction,
  logAuditEvent,
  resolveAuditRequestId,
  type AuditAction,
} from './audit'

describe('isKnownAuditAction', () => {
  it('accepts every action in the registered list', () => {
    for (const action of AUDIT_ACTIONS) {
      expect(isKnownAuditAction(action)).toBe(true)
    }
  })

  it('rejects an unregistered string', () => {
    expect(isKnownAuditAction('invoice.made_up_action')).toBe(false)
  })

  it('rejects an empty string', () => {
    expect(isKnownAuditAction('')).toBe(false)
  })
})

describe('resolveAuditRequestId', () => {
  it('returns the inbound x-request-id header when present', () => {
    const headers = new Headers({ 'x-request-id': 'req_abcdefgh12345678' })
    expect(resolveAuditRequestId(headers)).toBe('req_abcdefgh12345678')
  })

  it('generates a request id when the header is absent', () => {
    const id = resolveAuditRequestId(new Headers())
    expect(id).toMatch(/^req_/)
  })

  it('never returns an empty string', () => {
    expect(resolveAuditRequestId(new Headers()).length).toBeGreaterThan(0)
  })
})

describe('logAuditEvent', () => {
  beforeEach(() => {
    auditEventCreate.mockReset()
    auditEventCreate.mockResolvedValue({ id: 'audit-1' })
  })

  it('writes a known action with its request id', async () => {
    await logAuditEvent('invoice-1', 'invoice.paid', 'user-1', null, 'req_abc12345')
    expect(auditEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invoiceId: 'invoice-1',
          eventType: 'invoice.paid',
          actorId: 'user-1',
          requestId: 'req_abc12345',
        }),
      })
    )
  })

  it('rejects an eventType outside the registered list even if the type system is bypassed', async () => {
    await expect(
      logAuditEvent('invoice-1', 'not.a.real.action' as AuditAction, 'user-1', null, 'req_abc12345')
    ).rejects.toThrow(/not a registered AuditAction/)
    expect(auditEventCreate).not.toHaveBeenCalled()
  })

  it('rejects a missing requestId', async () => {
    await expect(logAuditEvent('invoice-1', 'invoice.paid', 'user-1', null, '')).rejects.toThrow(
      /requestId is required/
    )
    expect(auditEventCreate).not.toHaveBeenCalled()
  })

  it('allows a null actorId for system-originated events', async () => {
    await logAuditEvent('invoice-1', 'invoice.auto_cancelled', null, { reason: 'x' }, 'cron:job-1')
    expect(auditEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ actorId: null }) })
    )
  })

  it('uses the provided transaction client when given one', async () => {
    const txCreate = vi.fn().mockResolvedValue({ id: 'audit-2' })
    const tx = { auditEvent: { create: txCreate } }
    await logAuditEvent('invoice-1', 'invoice.paid', 'user-1', null, 'req_abc12345', tx as any)
    expect(txCreate).toHaveBeenCalled()
    expect(auditEventCreate).not.toHaveBeenCalled()
  })
})

describe('routes only log registered audit actions', () => {
  // Statically scans every route file for logAuditEvent(<id>, '<literal>', ...)
  // calls and asserts the literal is in AUDIT_ACTIONS. Catches a route that
  // introduces a new ad-hoc event-type string without registering it first
  // (the compiler would already reject this for a typed call site, but this
  // also catches a dynamic/untyped call, e.g. `as any`).
  const appDir = join(__dirname, '..', 'app', 'api')

  function listRouteFiles(dir: string): string[] {
    const files: string[] = []
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      const stats = statSync(full)
      if (stats.isDirectory()) {
        files.push(...listRouteFiles(full))
      } else if (entry === 'route.ts') {
        files.push(full)
      }
    }
    return files
  }

  it('contains no logAuditEvent call with an unregistered literal event type', () => {
    const pattern = /logAuditEvent\(\s*[^,]+,\s*(?:'([^']+)'|"([^"]+)")/g
    const offenders: string[] = []

    for (const file of listRouteFiles(appDir)) {
      const source = readFileSync(file, 'utf8')
      let match: RegExpExecArray | null
      while ((match = pattern.exec(source))) {
        const literal = match[1] ?? match[2]
        if (!isKnownAuditAction(literal)) {
          offenders.push(`${file}: "${literal}"`)
        }
      }
    }

    expect(offenders).toEqual([])
  })
})
