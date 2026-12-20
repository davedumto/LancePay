// Deprecated namespace alias — the canonical implementation lives at
// /api/clients/[id]/portal-sessions (app/api/clients/[id]/portal-sessions/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../../../clients/[id]/portal-sessions/route'
export { POST } from '../../../../clients/[id]/portal-sessions/route'
