// Deprecated namespace alias — the canonical implementation lives at
// /api/time-entries (app/api/time-entries/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../time-entries/route'
export { POST } from '../../time-entries/route'
