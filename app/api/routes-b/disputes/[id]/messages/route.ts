// Deprecated namespace alias — the canonical implementation lives at
// /api/disputes/[id]/messages (app/api/disputes/[id]/messages/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../../../disputes/[id]/messages/route'
export { POST } from '../../../../disputes/[id]/messages/route'
