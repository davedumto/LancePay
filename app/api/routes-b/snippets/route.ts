// Deprecated namespace alias — the canonical implementation lives at
// /api/snippets (app/api/snippets/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../snippets/route'
export { POST } from '../../snippets/route'
