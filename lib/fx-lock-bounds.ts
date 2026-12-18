// Limits for the invoice FX lock settings. Kept free of imports so both the
// runtime readers (lib/invoice-fx-lock.ts) and the startup validator
// (lib/server-env.ts) share one definition. Documented in .env.example.

export interface FxLockSetting {
  name: string
  defaultMinutes: number
  minMinutes: number
  maxMinutes: number
}

/**
 * How long a new lock stays valid. Under 15 minutes a client cannot realistically
 * open the invoice and pay; past 7 days the rate no longer tracks the market.
 */
export const FX_LOCK_TTL: FxLockSetting = {
  name: 'INVOICE_FX_LOCK_TTL_MINUTES',
  defaultMinutes: 24 * 60,
  minMinutes: 15,
  maxMinutes: 7 * 24 * 60,
}

/**
 * Oldest snapshot a new lock may freeze. Under 5 minutes normal polling gaps
 * would block every lock; past 24 hours the rate is stale.
 */
export const FX_LOCK_MAX_SNAPSHOT_AGE: FxLockSetting = {
  name: 'INVOICE_FX_LOCK_MAX_SNAPSHOT_AGE_MINUTES',
  defaultMinutes: 60,
  minMinutes: 5,
  maxMinutes: 24 * 60,
}

export const FX_LOCK_SETTINGS = [FX_LOCK_TTL, FX_LOCK_MAX_SNAPSHOT_AGE]

export type FxLockMinutes =
  | { status: 'unset' | 'invalid' | 'ok'; minutes: number }
  | { status: 'clamped'; minutes: number; requested: string }

/**
 * Reads a setting in minutes. Unset and non-positive-integer values resolve to
 * the default; whole numbers outside the bounds resolve to the nearest bound.
 */
export function resolveFxLockMinutes(
  setting: FxLockSetting,
  env: Record<string, string | undefined>,
): FxLockMinutes {
  const raw = env[setting.name]?.trim()
  if (!raw) return { status: 'unset', minutes: setting.defaultMinutes }
  // Number() of a very long digit string is still comparable (or Infinity), so
  // such typos clamp to the maximum like any other oversized value.
  const parsed = /^\d+$/.test(raw) ? Number(raw) : 0
  if (parsed <= 0) return { status: 'invalid', minutes: setting.defaultMinutes }

  const minutes = Math.min(Math.max(parsed, setting.minMinutes), setting.maxMinutes)
  return minutes === parsed
    ? { status: 'ok', minutes }
    : { status: 'clamped', minutes, requested: raw }
}
