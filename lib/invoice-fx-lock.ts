import type { FxRateSnapshot, InvoiceFxLock } from '@prisma/client'
import { serializeFxRate } from '@/lib/fx-rates'
import {
  FX_LOCK_MAX_SNAPSHOT_AGE,
  FX_LOCK_TTL,
  resolveFxLockMinutes,
  type FxLockSetting,
} from '@/lib/fx-lock-bounds'
import { logger } from '@/lib/logger'

// Invoice FX locks freeze an FxRateSnapshot so the client sees a stable NGN
// amount. A lock is honored until expiresAt, which is always computed on the
// server from the configured TTL. The settings are bounded by lib/fx-lock-bounds.ts.

export const FX_LOCK_TARGET_CURRENCY = 'NGN'

function settingMs(setting: FxLockSetting, env: NodeJS.ProcessEnv): number {
  const { name, minMinutes, maxMinutes } = setting
  const { status, minutes } = resolveFxLockMinutes(setting, env)
  if (status === 'clamped') {
    logger.warn(
      { setting: name, configured: env[name], minMinutes, maxMinutes, using: minutes },
      'FX lock setting is out of bounds and was clamped',
    )
  } else if (status === 'invalid') {
    logger.warn(
      { setting: name, configured: env[name], using: minutes },
      'FX lock setting is not a positive whole number; using the default',
    )
  }
  return minutes * 60_000
}

/** How long a new lock stays valid (INVOICE_FX_LOCK_TTL_MINUTES). */
export function fxLockTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  return settingMs(FX_LOCK_TTL, env)
}

/**
 * The oldest snapshot a new lock may freeze (INVOICE_FX_LOCK_MAX_SNAPSHOT_AGE_MINUTES),
 * so a lock never presents a stale market rate as current.
 */
export function fxLockMaxSnapshotAgeMs(env: NodeJS.ProcessEnv = process.env): number {
  return settingMs(FX_LOCK_MAX_SNAPSHOT_AGE, env)
}

/** A lock is expired from its expiresAt instant onwards. */
export function isFxLockExpired(expiresAt: Date, now: Date): boolean {
  return now.getTime() >= expiresAt.getTime()
}

export function serializeFxLock(lock: InvoiceFxLock & { fxRateSnapshot: FxRateSnapshot }) {
  return {
    id: lock.id,
    invoiceId: lock.invoiceId,
    sourceAmount: lock.sourceAmount.toFixed(2),
    sourceCurrency: lock.sourceCurrency,
    lockedAmount: lock.lockedAmount.toFixed(2),
    lockedCurrency: lock.lockedCurrency,
    ...serializeFxRate({ snapshot: lock.fxRateSnapshot, inverted: lock.inverted }),
    lockedAt: lock.createdAt.toISOString(),
    expiresAt: lock.expiresAt.toISOString(),
  }
}
