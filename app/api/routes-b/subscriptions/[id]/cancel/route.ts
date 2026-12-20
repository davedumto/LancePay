// Deprecated namespace alias — the canonical implementation lives at
// /api/subscriptions/[id]/cancel (app/api/subscriptions/[id]/cancel/route.ts).
// The canonical route exports POST; PATCH is kept as a verb alias delegating
// to it so existing clients keep working.
// See docs/MODULES.md#api-namespaces for the namespace policy.

import { POST as __canonicalPOST } from '../../../../subscriptions/[id]/cancel/route'

export function PATCH(request: Request, context?: unknown) {
  return __canonicalPOST(request as never, context as never)
}
