// Deprecated namespace alias — the canonical implementation lives at
// /api/api-keys (app/api/api-keys/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../api-keys/route'
export { POST } from '../../api-keys/route'
