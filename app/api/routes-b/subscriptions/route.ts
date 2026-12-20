// Deprecated namespace alias — the canonical implementation lives at
// /api/subscriptions (app/api/subscriptions/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../subscriptions/route'
export { POST } from '../../subscriptions/route'
