// Deprecated namespace alias — the canonical implementation lives at
// /api/income-verifications/[id] (app/api/income-verifications/[id]/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { DELETE } from '../../../income-verifications/[id]/route'
