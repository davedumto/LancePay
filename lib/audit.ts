import crypto, { createHmac } from "crypto";
import { prisma } from "@/lib/db";
import { resolveClientIp } from "@/lib/client-ip";
import { resolveRequestId } from "@/lib/request-id";

const AUDIT_SECRET =
  process.env.AUDIT_SECRET || "default-audit-secret-change-in-production";

interface AuditMetadata {
  ip?: string;
  userAgent?: string;
  [key: string]: unknown;
}

/**
 * Every event type a route is allowed to log. Keeping this as a typed list
 * (rather than letting callers pass an arbitrary string) is what makes audit
 * logs queryable and lets `isKnownAuditAction` catch a typo'd or
 * never-registered action at the call site instead of silently writing a
 * one-off string that nothing can filter on later.
 */
export const AUDIT_ACTIONS = [
  "invoice.paid",
  "invoice.viewed",
  "invoice.tip_added",
  "invoice.voided",
  "invoice.write_off",
  "invoice.credit_applied",
  "invoice.auto_cancelled",
  "invoice.allocations_rebalanced",
  "invoice.fx_rate_locked",
  "invoice.signature.requested",
  "manual_payment.reconciled",
  "referral_earning_clawed_back",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export function isKnownAuditAction(value: string): value is AuditAction {
  return (AUDIT_ACTIONS as readonly string[]).includes(value);
}

/**
 * Resolves the request id to stamp on an audit entry from the inbound
 * request's `x-request-id` header (set by `middleware.ts` for every request,
 * generating one when the client didn't send one) — so every audit entry
 * logged from an HTTP route always carries a real, non-empty request id.
 * Jobs with no inbound request (cron) pass a fixed job identifier instead;
 * see call sites.
 */
export function resolveAuditRequestId(headers: Headers): string {
  return resolveRequestId(headers.get("x-request-id"));
}

/**
 * Recursively sorts object keys so the signed payload is independent of
 * JSON key order. Arrays keep their order; primitives pass through.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalize(record[key])]),
    );
  }
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value ?? {}));
}

/**
 * Signed payload layout (HMAC-SHA256 keyed by AUDIT_SECRET):
 *
 *   `${invoiceId}:${eventType}:${timestamp}:${canonicalJSON(metadata)}`
 *
 * - `timestamp` is the event's ISO-8601 `createdAt`, persisted on the
 *   AuditEvent row by `logAuditEvent` so signatures remain verifiable
 *   after the fact.
 * - `canonicalJSON` is `JSON.stringify` over metadata with all object
 *   keys sorted recursively, so verification does not depend on the key
 *   order the metadata happened to be stored or retrieved in.
 */
export function generateSignature(
  invoiceId: string,
  eventType: string,
  timestamp: string,
  metadata: AuditMetadata | null,
): string {
  const payload = `${invoiceId}:${eventType}:${timestamp}:${stableStringify(metadata || {})}`;
  return createHmac("sha256", AUDIT_SECRET).update(payload).digest("hex");
}

/**
 * Verifies an audit log event signature using constant-time comparison.
 *
 * Why constant-time comparison matters here:
 * Even though this verification helper may be latent or currently unused in public user paths,
 * standard string equality (`===`) short-circuits on the first mismatched byte, leaking timing
 * information observable over network requests. An attacker could exploit such timing differences
 * to iteratively forge valid HMAC signatures byte-by-byte. Using `crypto.timingSafeEqual`
 * ensures comparisons execute in constant time regardless of where mismatches occur.
 *
 * We also guard against length mismatches since `timingSafeEqual` throws if buffer lengths differ.
 */
export function verifySignature(
  invoiceId: string,
  eventType: string,
  timestamp: string,
  metadata: AuditMetadata | null,
  signature: string,
): boolean {
  if (!signature || typeof signature !== "string") {
    return false;
  }

  const expected = generateSignature(invoiceId, eventType, timestamp, metadata);
  const expectedBuf = Buffer.from(expected, "utf8");
  const suppliedBuf = Buffer.from(signature, "utf8");

  if (expectedBuf.length !== suppliedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, suppliedBuf);
}

/**
 * Logs one audit event for an invoice.
 *
 * `eventType` is restricted to {@link AuditAction} so a route can only log an
 * action that's in the known list — see `isKnownAuditAction`. `requestId`
 * must be provided on every call: routes get one from
 * {@link resolveAuditRequestId}, and a job with no inbound HTTP request (a
 * cron handler) passes a fixed job identifier instead (e.g.
 * `"cron:cancel-overdue-invoices"`) so every row still carries something to
 * correlate against logs, even without a real per-request id.
 */
export async function logAuditEvent(
  invoiceId: string,
  eventType: AuditAction,
  actorId: string | null,
  metadata: AuditMetadata | null,
  requestId: string,
  tx?: any,
) {
  if (!isKnownAuditAction(eventType)) {
    // TypeScript already blocks this for in-repo callers; this only catches
    // a value that reached here via an `any`/untyped path at runtime.
    throw new Error(`logAuditEvent: "${eventType}" is not a registered AuditAction`);
  }
  if (!requestId) {
    throw new Error("logAuditEvent: requestId is required");
  }

  const timestamp = new Date().toISOString();
  const signature = generateSignature(
    invoiceId,
    eventType,
    timestamp,
    metadata,
  );

  const client = tx || prisma;

  return client.auditEvent.create({
    data: {
      invoiceId,
      eventType,
      actorId,
      metadata: metadata ?? undefined,
      requestId,
      signature,
      // Persist the exact timestamp that was signed so verifySignature can
      // reproduce the payload from the stored row.
      createdAt: new Date(timestamp),
    },
  });
}

/**
 * Mask an IP address to prevent user tracking.
 *
 * - IPv4 (`a.b.c.d`) keeps the first two octets: `a.b.***.***`
 * - IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is masked as IPv4
 * - Other IPv6 addresses keep the first two hextets: `h1:h2:****`
 * - Anything else is fully masked as `****`
 *
 * @param ip - IP address to mask
 * @returns Masked IP or undefined for empty input
 */
function maskIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;

  const ipv4Mapped = ip.match(/::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (ipv4Mapped) {
    return maskIp(ipv4Mapped[1]);
  }

  const parts = ip.split(".");
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    return `${parts[0]}.${parts[1]}.***.***`;
  }

  if (ip.includes(":")) {
    const hextets = ip.split(":").filter(Boolean);
    if (hextets.length >= 2) {
      return `${hextets[0]}:${hextets[1]}:****`;
    }
    return "****";
  }

  return "****";
}

/**
 * Mask an email address to prevent identification
 * @param email - Email to mask
 * @returns Masked email (e.g., u***@example.com) or undefined
 */
function maskEmail(email: string | undefined): string | undefined {
  if (!email) return undefined;
  const [local, domain] = email.split("@");
  if (!local || !domain) return undefined;
  return `${local.charAt(0)}***@${domain}`;
}

/** Maximum depth maskSensitiveData will recurse into nested metadata. */
const MAX_MASK_DEPTH = 5;

/**
 * Recursively mask PII inside metadata: `ip` fields via maskIp, `userAgent`
 * fields are blanked, and any string containing `@` is treated as an email
 * and masked via maskEmail — at every nesting level, including inside arrays.
 * Depth is capped to stay safe on deeply nested or cyclic structures.
 */
function maskNode(value: unknown, depth: number): unknown {
  if (depth > MAX_MASK_DEPTH) return value;

  if (Array.isArray(value)) {
    return value.map((item) => maskNode(item, depth + 1));
  }

  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === "ip" && typeof child === "string") {
        out[key] = maskIp(child);
      } else if (key === "userAgent" && typeof child === "string") {
        out[key] = "***";
      } else {
        out[key] = maskNode(child, depth + 1);
      }
    }
    return out;
  }

  if (typeof value === "string" && value.includes("@")) {
    return maskEmail(value);
  }

  return value;
}

/**
 * Mask sensitive data in audit metadata for non-owners
 *
 * @param metadata - Raw audit metadata
 * @param isOwner - Whether requestor is the invoice owner
 * @returns Original metadata if owner, masked if not
 */
export function maskSensitiveData(
  metadata: AuditMetadata | null,
  isOwner: boolean = false,
): AuditMetadata | null {
  if (!metadata || isOwner) return metadata;

  return maskNode(metadata, 0) as AuditMetadata;
}

export function extractRequestMetadata(headers: Headers): AuditMetadata {
  const ip = resolveClientIp(headers);
  return {
    ip: ip === 'anonymous' ? undefined : ip,
    userAgent: headers.get("user-agent") || undefined,
  };
}
