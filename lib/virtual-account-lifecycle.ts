/** Statuses a VirtualAccount can be in besides "active". */
export const CLOSED_VIRTUAL_ACCOUNT_STATUS = "closed";

/**
 * A deposit against a virtual account that is not `active` (closed, or any
 * other non-active status) should never be auto-credited: the number may
 * have been rotated away from, or the account deactivated, after the payer
 * was given it. Route it to manual review instead of completing it.
 */
export function shouldRouteDepositToReview(
  virtualAccountStatus: string,
): boolean {
  return virtualAccountStatus !== "active";
}

export const VIRTUAL_ACCOUNT_CLOSURE_REASON_MAX_LENGTH = 100;
