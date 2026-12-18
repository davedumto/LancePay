import { collectiveWalletSigner } from './signer'
import type { TransactionSigner } from './signer'
import { submitMultisigPaymentWithRetry } from './stellar'
import type { StellarPaymentResult } from './stellar'

export interface CollectivePaymentSubmission {
  destinationAddress: string
  amountUsdc: string
  memo?: string | null
}

type SubmitFn = (
  signer: TransactionSigner,
  destinationAddress: string,
  amount: string,
  memo?: string
) => Promise<StellarPaymentResult>

/**
 * Execute an approved collective wallet (multisig) proposal payment.
 *
 * The execution path only ever sees a {@link TransactionSigner}: with the
 * default `local` backend the signer lazily decrypts the wallet's stored
 * secret when Stellar asks for a signature, and with the `kms` backend no
 * secret material enters the process at all.
 */
export async function executeApprovedMultisigPayment(
  wallet: { encryptedSecretKey: string | null },
  payment: CollectivePaymentSubmission,
  deps?: { submit?: SubmitFn }
): Promise<StellarPaymentResult> {
  const signer = collectiveWalletSigner(wallet)
  const submit = deps?.submit ?? submitMultisigPaymentWithRetry
  return submit(
    signer,
    payment.destinationAddress,
    payment.amountUsdc,
    payment.memo ?? undefined
  )
}
