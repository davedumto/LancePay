// Deprecated namespace alias — the canonical implementation lives at
// /api/api-keys/[id] (app/api/api-keys/[id]/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { DELETE } from '../../../api-keys/[id]/route'
