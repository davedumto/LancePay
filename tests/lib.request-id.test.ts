import { describe, it, expect, vi } from 'vitest'
import {
  isValidRequestId,
  sanitizeRequestId,
  resolveRequestId,
  requestIdHeader,
} from '@/lib/request-id'
import { getRequestLogger, logger } from '@/lib/logger'

describe('request id sanitization', () => {
  it('accepts a well-formed incoming id', () => {
    expect(sanitizeRequestId('abc123XYZ_-')).toBe('abc123XYZ_-')
    expect(resolveRequestId('req_01JABCDE')).toBe('req_01JABCDE')
  })

  it('generates an id when none is provided', () => {
    const id = resolveRequestId(null)
    expect(id).toMatch(/^req_[0-9a-f-]{36}$/)
    expect(isValidRequestId(id)).toBe(true)
  })

  it('rejects oversized ids', () => {
    expect(sanitizeRequestId('a'.repeat(200))).toBeNull()
    expect(resolveRequestId('a'.repeat(200))).toMatch(/^req_/)
  })

  it('rejects unsafe characters', () => {
    for (const bad of [
      'id with spaces',
      'id\nwith\nnewlines',
      'id;drop table',
      'id<script>',
      'id"quoted"',
      '',
      '   ',
    ]) {
      expect(sanitizeRequestId(bad), bad).toBeNull()
    }
  })

  it('rejects too-short ids', () => {
    expect(sanitizeRequestId('abc')).toBeNull()
    expect(sanitizeRequestId('1234567')).toBeNull() // 7 chars, needs 8+
    expect(sanitizeRequestId('12345678')).toBe('12345678')
  })
})

describe('requestIdHeader', () => {
  it('emits the x-request-id header only when present', () => {
    expect(requestIdHeader('req_abc')).toEqual({ 'x-request-id': 'req_abc' })
    expect(requestIdHeader(null)).toEqual({})
    expect(requestIdHeader(undefined)).toEqual({})
  })
})

describe('getRequestLogger', () => {
  it('returns a child logger carrying the request id', () => {
    const childSpy = vi.spyOn(logger, 'child')
    getRequestLogger('req_test123')
    expect(childSpy).toHaveBeenCalledWith({ requestId: 'req_test123' })
    childSpy.mockRestore()
  })

  it('returns the base logger without an id', () => {
    const childSpy = vi.spyOn(logger, 'child')
    expect(getRequestLogger(null)).toBe(logger)
    expect(getRequestLogger(undefined)).toBe(logger)
    expect(childSpy).not.toHaveBeenCalled()
    childSpy.mockRestore()
  })
})
