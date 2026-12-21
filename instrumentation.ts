/**
 * Next.js instrumentation hook — runs once per server instance at boot.
 *
 * Validates the treasury wallet configuration (format is already enforced by
 * `validateServerEnv`; here we additionally check the account exists on
 * Horizon). Misconfiguration fails fast with a clear error; transient Horizon
 * outages are logged and tolerated inside `assertTreasuryWallet`.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return

  // Fails startup if E2E_TEST_MODE=1 reaches a production boot; warns (does
  // not fail) if it's enabled in a non-production boot. Runs regardless of
  // NODE_ENV, unlike the treasury check below.
  const { assertE2EBypassSafe } = await import('./lib/e2e-auth')
  assertE2EBypassSafe()

  // Only production boots hard-fail on treasury misconfiguration; dev and
  // preview environments legitimately run without it (env validation only
  // warns outside production).
  if (process.env.NODE_ENV !== 'production') return

  try {
    const { assertTreasuryWallet } = await import('./lib/treasury')
    await assertTreasuryWallet()
  } catch (error) {
    // Re-throw so the deployment surfaces the misconfiguration instead of
    // booting into a state where withdrawals silently cannot route funds.
    throw error
  }
}
