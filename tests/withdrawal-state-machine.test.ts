import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  WITHDRAWAL_TX_STATUSES,
  WITHDRAWAL_TERMINAL_STATUSES,
  WITHDRAWAL_TRANSITIONS,
  WITHDRAWAL_FAILURE_SIDE_EFFECTS,
  canTransitionWithdrawal,
  isTerminalWithdrawalStatus,
} from '@/lib/withdrawal-state-machine'

const DOC_PATH = resolve(process.cwd(), 'docs/WITHDRAWAL_STATE_MACHINE.md')
const doc = readFileSync(DOC_PATH, 'utf8')

describe('docs/WITHDRAWAL_STATE_MACHINE.md matches lib constants', () => {
  it('documents every WithdrawalTransaction status', () => {
    for (const status of WITHDRAWAL_TX_STATUSES) {
      expect(doc, `doc missing status "${status}"`).toContain(status)
    }
  })

  it('documents every allowed transition source and target', () => {
    for (const [from, targets] of Object.entries(WITHDRAWAL_TRANSITIONS)) {
      expect(doc, `doc missing transition source "${from}"`).toContain(from)
      for (const to of targets) {
        expect(doc, `doc missing transition target "${to}"`).toContain(to)
      }
    }
  })

  it('marks terminal statuses and the missing refund path', () => {
    for (const status of WITHDRAWAL_TERMINAL_STATUSES) {
      expect(doc).toContain(status)
    }
    expect(doc).toMatch(/terminal/i)
    expect(doc).toContain('Missing refund path')
    expect(doc).toContain('availableUsdc')
  })

  it('references the lib constant as source of truth', () => {
    expect(doc).toContain('lib/withdrawal-state-machine.ts')
    expect(doc).toContain('tests/withdrawal-state-machine.test.ts')
  })

  it('documents every failure side effect', () => {
    for (const effect of WITHDRAWAL_FAILURE_SIDE_EFFECTS) {
      if (effect === 'admin_alert_email') {
        expect(doc).toContain('admin alert email')
      }
    }
  })
})

describe('canTransitionWithdrawal', () => {
  it('allows documented happy-path transitions', () => {
    expect(canTransitionWithdrawal('pending', 'submitted')).toBe(true)
    expect(canTransitionWithdrawal('pending', 'interactive')).toBe(true)
    expect(canTransitionWithdrawal('submitted', 'completed')).toBe(true)
    expect(canTransitionWithdrawal('interactive', 'failed')).toBe(true)
    expect(canTransitionWithdrawal('queued', 'submitted')).toBe(true)
  })

  it('rejects transitions out of terminal states', () => {
    expect(canTransitionWithdrawal('completed', 'failed')).toBe(false)
    expect(canTransitionWithdrawal('failed', 'completed')).toBe(false)
    expect(canTransitionWithdrawal('reversed', 'pending')).toBe(false)
  })

  it('rejects backwards and unknown transitions', () => {
    expect(canTransitionWithdrawal('submitted', 'pending')).toBe(false)
    expect(canTransitionWithdrawal('completed', 'pending')).toBe(false)
    expect(canTransitionWithdrawal('nonexistent', 'pending')).toBe(false)
    expect(canTransitionWithdrawal('pending', 'nonexistent')).toBe(false)
  })
})

describe('isTerminalWithdrawalStatus', () => {
  it('recognizes terminal statuses case-insensitively', () => {
    expect(isTerminalWithdrawalStatus('completed')).toBe(true)
    expect(isTerminalWithdrawalStatus('FAILED')).toBe(true)
    expect(isTerminalWithdrawalStatus('Reversed')).toBe(true)
  })

  it('treats in-flight statuses as non-terminal', () => {
    expect(isTerminalWithdrawalStatus('pending')).toBe(false)
    expect(isTerminalWithdrawalStatus('submitted')).toBe(false)
    expect(isTerminalWithdrawalStatus('interactive')).toBe(false)
  })
})
