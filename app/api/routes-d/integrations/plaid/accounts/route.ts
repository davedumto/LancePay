// Deprecated namespace alias — the canonical implementation lives at
// /api/integrations/plaid/accounts (app/api/integrations/plaid/accounts/route.ts). This file only re-exports the
// shared handlers so both paths return identical responses.
// See docs/MODULES.md#api-namespaces for the namespace policy.

export { GET } from '../../../../integrations/plaid/accounts/route'
