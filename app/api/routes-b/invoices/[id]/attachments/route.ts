// Deprecated namespace alias — the canonical implementation lives at
// /api/invoices/[id]/attachments (app/api/invoices/[id]/attachments/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../../../invoices/[id]/attachments/route'
export { POST } from '../../../../invoices/[id]/attachments/route'
