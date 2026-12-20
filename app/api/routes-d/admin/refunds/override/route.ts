// Deprecated namespace alias — the canonical implementation lives at
// /api/admin/refunds/override (app/api/admin/refunds/override/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { POST } from '../../../../admin/refunds/override/route'
