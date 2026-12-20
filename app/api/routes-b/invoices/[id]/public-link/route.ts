// Deprecated namespace alias — the canonical implementation lives at
// /api/invoices/[id]/public-link (app/api/invoices/[id]/public-link/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { POST } from '../../../../invoices/[id]/public-link/route'
