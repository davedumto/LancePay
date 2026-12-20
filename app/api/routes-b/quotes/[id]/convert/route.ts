// Deprecated namespace alias — the canonical implementation lives at
// /api/quotes/[id]/convert (app/api/quotes/[id]/convert/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { POST } from '../../../../quotes/[id]/convert/route'
