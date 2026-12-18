import { Keypair } from '@stellar/stellar-sdk'
import { decrypt } from './crypto'

/**
 * Minimal signing surface required by Stellar transaction submission.
 *
 * `Keypair` satisfies this interface, so the local implementation can return
 * the decrypted keypair directly while a KMS-backed implementation only needs
 * to provide `publicKey()`/`signDecorated()` without exposing key material to
 * the application process.
 */
export interface TransactionSigner {
  publicKey(): string
  sign(data: Buffer): Buffer
  signDecorated(data: Buffer): unknown
}

export type CollectiveSignerBackend = 'local' | 'kms'

export function collectiveSignerBackend(): CollectiveSignerBackend {
  return process.env.COLLECTIVE_WALLET_SIGNER_BACKEND === 'kms' ? 'kms' : 'local'
}

/**
 * Local implementation: decrypts the collective wallet's stored secret key
 * inside the application process. This is the current production backend.
 *
 * Decryption is deferred until the first signing operation so simply holding
 * a signer (e.g. while building a transaction) does not materialize the
 * secret earlier than necessary.
 */
export class LocalDecryptingSigner implements TransactionSigner {
  private keypair: Keypair | null = null

  constructor(private readonly encryptedSecretKey: string) {}

  private instance(): Keypair {
    if (!this.keypair) {
      this.keypair = Keypair.fromSecret(decrypt(this.encryptedSecretKey))
    }
    return this.keypair
  }

  publicKey(): string {
    return this.instance().publicKey()
  }

  sign(data: Buffer): Buffer {
    return this.instance().sign(data)
  }

  signDecorated(data: Buffer): unknown {
    return this.instance().signDecorated(data)
  }
}

export class KmsSignerNotConfiguredError extends Error {
  constructor(keyId: string) {
    super(
      `KMS signer "${keyId}" is not configured. ` +
        'KMS-backed collective wallet signing is not implemented yet; ' +
        'set COLLECTIVE_WALLET_SIGNER_BACKEND=local or wire a KMS client.'
    )
    this.name = 'KmsSignerNotConfiguredError'
  }
}

/**
 * KMS-shaped adapter stub. Models the interface a real KMS signer must
 * implement (key id + public key resolution, remote signing) without any key
 * material entering the process. Signing throws until a KMS client is wired
 * in, which keeps misconfigured deployments loud rather than silently
 * falling back to local decryption.
 */
export class KmsBackedSigner implements TransactionSigner {
  constructor(
    private readonly keyId: string,
    private readonly address?: string
  ) {}

  publicKey(): string {
    if (!this.address) {
      throw new KmsSignerNotConfiguredError(this.keyId)
    }
    return this.address
  }

  sign(): Buffer {
    throw new KmsSignerNotConfiguredError(this.keyId)
  }

  signDecorated(): unknown {
    throw new KmsSignerNotConfiguredError(this.keyId)
  }
}

/**
 * Resolve the signer used to execute an approved collective wallet proposal.
 *
 * Backend selection is env-driven:
 * - `local` (default): decrypt `wallet.encryptedSecretKey` lazily via
 *   {@link LocalDecryptingSigner}.
 * - `kms`: return a {@link KmsBackedSigner} keyed by
 *   `COLLECTIVE_WALLET_KMS_KEY_ID`. The encrypted secret is never read in
 *   this mode.
 */
export function collectiveWalletSigner(wallet: {
  encryptedSecretKey: string | null
}): TransactionSigner {
  if (collectiveSignerBackend() === 'kms') {
    const keyId = process.env.COLLECTIVE_WALLET_KMS_KEY_ID
    if (!keyId) {
      throw new Error(
        'COLLECTIVE_WALLET_KMS_KEY_ID is required when COLLECTIVE_WALLET_SIGNER_BACKEND=kms'
      )
    }
    return new KmsBackedSigner(keyId, process.env.COLLECTIVE_WALLET_KMS_PUBLIC_KEY)
  }

  if (!wallet.encryptedSecretKey) {
    throw new Error('Collective wallet has no signing key configured')
  }
  return new LocalDecryptingSigner(wallet.encryptedSecretKey)
}
