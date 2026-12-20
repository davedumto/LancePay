// Deprecated namespace alias — the canonical implementation lives at
// /api/admin/users/search (app/api/admin/users/search/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../../../admin/users/search/route'
