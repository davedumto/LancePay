// Deprecated namespace alias — the canonical implementation lives at
// /api/kyc-applications/sla-breaches (app/api/kyc-applications/sla-breaches/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../../kyc-applications/sla-breaches/route'
