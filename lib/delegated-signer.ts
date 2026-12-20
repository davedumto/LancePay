import { Keypair } from '@stellar/stellar-sdk'
import { logger } from '@/lib/logger'

/**
 * Delegated withdrawal signer keyring.
 *
 * `WITHDRAWAL_DELEGATE_SECRET_KEY` is the hot key that co-signs delegated USDC
 * debits out of user wallets (see `debitDelegatedUSDC` in lib/stellar.ts). A
 * single env var means a leaked key can debit every user account that lists it
 * as a signer, and there is no way to rotate without a flag day.
 *
 * This module introduces key ids and a rotation overlap:
 *
 * - `primary`  → `WITHDRAWAL_DELEGATE_SECRET_KEY`   (signs new debits)
 * - `previous` → `WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS` (rotation overlap)
 *
 * During rotation both env vars may be set. The primary signs new transactions
 * and its `keyId` is recorded on the Transaction row (`signingKeyId`) and in
 * the structured audit log, while the previous key remains valid on-chain
 * until every user account has been re-signed with the new delegate. See
 * docs/DELEGATED_SIGNER.md for the full procedure.
 */

export interface DelegatedSigner {
  /** Stable identifier recorded on transactions and audit entries. */
  keyId: string
  secretKey: string
  publicKey: string
}

export const DELEGATED_SIGNER_ENVS = {
  primary: 'WITHDRAWAL_DELEGATE_SECRET_KEY',
  previous: 'WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS',
} as const

export type DelegatedSignerKeyId = keyof typeof DELEGATED_SIGNER_ENVS

const ROTATION_AUDIT_KEY = 'audit.delegatedSignerRotations'
const ROTATION_AUDIT_LIMIT = 100

export interface DelegatedSignerRotationEntry {
  at: string
  keyId: string
  publicKey: string
  actor: string
  note?: string
  signers: { keyId: string; publicKey: string }[]
}

/** All configured delegated signers, primary first. Invalid secrets are skipped with a warning. */
export function resolveDelegatedSigners(
  env: NodeJS.ProcessEnv = process.env,
): DelegatedSigner[] {
  const signers: DelegatedSigner[] = []
  const seen = new Set<string>()

  for (const [keyId, envName] of Object.entries(DELEGATED_SIGNER_ENVS)) {
    const secretKey = env[envName]
    if (!secretKey) continue
    try {
      const publicKey = Keypair.fromSecret(secretKey).publicKey()
      if (seen.has(publicKey)) continue
      seen.add(publicKey)
      signers.push({ keyId, secretKey, publicKey })
    } catch {
      logger.warn({ keyId, envName }, 'Delegated signer env var is not a valid Stellar secret key')
    }
  }

  return signers
}

/** The signer used for new debits: primary when set, otherwise the rotation-overlap previous key. */
export function getActiveDelegatedSigner(
  env: NodeJS.ProcessEnv = process.env,
): DelegatedSigner | null {
  return resolveDelegatedSigners(env)[0] ?? null
}

/** Public keys of every configured signer - the set user accounts must authorize during overlap. */
export function getDelegatedSignerPublicKeys(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return resolveDelegatedSigners(env).map((s) => s.publicKey)
}

/**
 * Append a rotation event to the shared audit store (`SystemConfig`). Called by
 * the admin rotation endpoint after an env change so every rotation leaves a
 * durable, queryable record of who rotated, when, and which keys were active.
 */
export async function recordDelegatedSignerRotation(entry: {
  keyId: string
  actor: string
  note?: string
}): Promise<DelegatedSignerRotationEntry> {
  const { prisma } = await import('./db')

  const signer = resolveDelegatedSigners().find((s) => s.keyId === entry.keyId)
  if (!signer) {
    throw new Error(`No delegated signer configured for keyId "${entry.keyId}"`)
  }

  const record: DelegatedSignerRotationEntry = {
    at: new Date().toISOString(),
    keyId: signer.keyId,
    publicKey: signer.publicKey,
    actor: entry.actor,
    ...(entry.note ? { note: entry.note } : {}),
    signers: resolveDelegatedSigners().map((s) => ({ keyId: s.keyId, publicKey: s.publicKey })),
  }

  const row = await prisma.systemConfig.findUnique({ where: { key: ROTATION_AUDIT_KEY } })
  let events: DelegatedSignerRotationEntry[] = []
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value)
      if (Array.isArray(parsed)) events = parsed
    } catch {
      events = []
    }
  }
  events.push(record)
  const trimmed = events.slice(-ROTATION_AUDIT_LIMIT)

  await prisma.systemConfig.upsert({
    where: { key: ROTATION_AUDIT_KEY },
    update: { value: JSON.stringify(trimmed), updatedBy: entry.actor },
    create: { key: ROTATION_AUDIT_KEY, value: JSON.stringify(trimmed), updatedBy: entry.actor },
  })

  logger.info(
    { actor: entry.actor, keyId: record.keyId, publicKey: record.publicKey, note: entry.note },
    'Delegated withdrawal signer rotation recorded',
  )

  return record
}
