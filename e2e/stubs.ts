import { Keypair } from '@stellar/stellar-sdk'

// Shared key material for e2e runs. Generated once per `playwright test`
// invocation and shared between playwright.config.ts (webServer env) and the
// spec files through this module, so the delegate signer, treasury and user
// wallet addresses are consistent within a run.
//
// These are throwaway testnet keys — never reuse them outside e2e.

export const delegateKeypair = Keypair.random()
export const treasuryKeypair = Keypair.random()

export const E2E_MOCK_PROVIDERS_PORT = 3999
export const E2E_APP_PORT = 3100
export const E2E_BASE_URL = `http://localhost:${E2E_APP_PORT}`
export const E2E_MOCK_URL = `http://localhost:${E2E_MOCK_PROVIDERS_PORT}`

export const E2E_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'

export function e2eServerEnv(databaseUrl: string | undefined): Record<string, string> {
  return {
    DATABASE_URL: databaseUrl ?? '',
    // Auth bypass for `e2e-test-<privyId>` bearer tokens (lib/e2e-auth.ts).
    E2E_TEST_MODE: '1',
    NODE_ENV: 'development',
    // Point Stellar + off-ramp at the mock provider server.
    NEXT_PUBLIC_STELLAR_HORIZON_URL: `${E2E_MOCK_URL}/horizon`,
    NEXT_PUBLIC_STELLAR_NETWORK: 'testnet',
    NEXT_PUBLIC_USDC_ISSUER: E2E_USDC_ISSUER,
    OFFRAMP_API_URL: `${E2E_MOCK_URL}/offramp`,
    OFFRAMP_API_KEY: 'e2e-offramp-key',
    OFFRAMP_API_SECRET: 'e2e-offramp-secret',
    WITHDRAWAL_DELEGATE_SECRET_KEY: delegateKeypair.secret(),
    TREASURY_WALLET_ADDRESS: treasuryKeypair.publicKey(),
    E2E_DELEGATE_PUBKEY: delegateKeypair.publicKey(),
    E2E_USDC_ISSUER,
    // MoonPay webhook signing secret — specs compute valid signatures.
    MOONPAY_WEBHOOK_KEY: 'e2e-moonpay-secret',
    // Email is not exercised; keep Resend configured-but-inert.
    RESEND_API_KEY: 're_e2e_dummy',
    RESEND_FROM: 'LancePay E2E <e2e@example.com>',
    // Privy client is constructed at module load; dummy values are fine
    // because e2e tokens bypass Privy verification.
    NEXT_PUBLIC_PRIVY_APP_ID: 'e2e-privy-app-id',
    PRIVY_APP_SECRET: 'e2e-privy-app-secret',
    NEXT_PUBLIC_APP_URL: E2E_BASE_URL,
  }
}
