import dns from "dns/promises";
import net from "net";

/**
 * SSRF protection for user-supplied webhook/callback URLs (#2234).
 *
 * Blocks:
 * - Private, loopback, link-local, and other non-public IP ranges, checked
 *   AFTER DNS resolution (not just by inspecting the hostname string), so a
 *   hostname like "evil.example.com" that resolves to 127.0.0.1 is caught.
 * - DNS rebinding: `fetchPublicUrl` re-resolves and re-validates immediately
 *   before the actual request, rather than trusting a check done earlier
 *   (e.g. at webhook-registration time).
 * - Redirects to private addresses: redirects are followed manually (not
 *   left to `fetch`'s automatic redirect handling), re-validating the
 *   `Location` target at every hop.
 */

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

const MAX_REDIRECTS = 5;

/**
 * IPv4 ranges that must never be used as a webhook/callback destination.
 * Includes loopback, private (RFC1918), link-local, CGNAT, and other
 * special-use ranges that can reach internal infrastructure.
 */
const BLOCKED_IPV4_RANGES: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // RFC1918 private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (includes cloud metadata endpoints)
  ["172.16.0.0", 12], // RFC1918 private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // RFC1918 private
  ["198.18.0.0", 15], // benchmark testing
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved
];

function ipv4ToInt(ip: string): number {
  return ip
    .split(".")
    .reduce((acc, octet) => (acc << 8) + parseInt(octet, 10), 0) >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  return BLOCKED_IPV4_RANGES.some(([base, prefix]) => {
    const baseInt = ipv4ToInt(base);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (ipInt & mask) === (baseInt & mask);
  });
}

function isBlockedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === "::1") return true; // loopback
  if (normalized === "::") return true; // unspecified
  if (normalized.startsWith("fe80:")) return true; // link-local
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // unique local (fc00::/7)
  // IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) must be checked as IPv4.
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedIpv4(mapped[1]);
  return false;
}

function isBlockedIp(ip: string): boolean {
  return net.isIPv4(ip) ? isBlockedIpv4(ip) : isBlockedIpv6(ip);
}

/**
 * Resolve a hostname and reject if ANY resolved address is non-public.
 * A hostname that resolves to multiple addresses (some public, some
 * private) is still blocked - delivery can't control which address the
 * underlying HTTP client picks.
 */
async function assertHostnameResolvesPublicly(hostname: string): Promise<void> {
  if (net.isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      throw new SsrfBlockedError(`Destination address is not allowed: ${hostname}`);
    }
    return;
  }

  let addresses: { address: string }[];
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new SsrfBlockedError(`Could not resolve destination host: ${hostname}`);
  }

  if (addresses.length === 0) {
    throw new SsrfBlockedError(`Destination host did not resolve: ${hostname}`);
  }

  for (const { address } of addresses) {
    if (isBlockedIp(address)) {
      throw new SsrfBlockedError(
        `Destination host resolves to a disallowed address: ${hostname} -> ${address}`,
      );
    }
  }
}

/**
 * Validate that a URL is safe to use as a webhook/callback destination:
 * http(s) only, and resolves exclusively to public IP addresses.
 * Throws SsrfBlockedError if not. Call this both at registration time and
 * again immediately before delivery (DNS can change between the two).
 */
export async function assertPublicUrl(rawUrl: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError("Destination URL is not a valid URL");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfBlockedError(`Unsupported URL scheme: ${url.protocol}`);
  }

  await assertHostnameResolvesPublicly(url.hostname);
}

/**
 * fetch() wrapper that re-validates the destination immediately before
 * each request, including every redirect hop, instead of trusting a check
 * done once at registration time or letting `fetch` follow redirects
 * automatically and unchecked.
 */
export async function fetchPublicUrl(
  targetUrl: string,
  init: RequestInit,
): Promise<Response> {
  let currentUrl = targetUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(currentUrl);

    const response = await fetch(currentUrl, { ...init, redirect: "manual" });

    const isRedirect = response.status >= 300 && response.status < 400;
    if (!isRedirect) {
      return response;
    }

    const location = response.headers.get("location");
    if (!location) {
      return response;
    }

    currentUrl = new URL(location, currentUrl).toString();
  }

  throw new SsrfBlockedError("Too many redirects while delivering webhook");
}
