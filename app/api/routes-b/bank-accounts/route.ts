// Deprecated namespace alias — the canonical implementation lives at
// /api/bank-accounts (app/api/bank-accounts/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../bank-accounts/route'
export { POST } from '../../bank-accounts/route'
