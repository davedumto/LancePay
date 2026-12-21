export interface ApiVersionInfo {
  version: string;
  status: "active" | "deprecated" | "sunset";
  releaseDate: string;
  sunsetDate: string | null;
  changelogUrl: string;
}

export interface ApiVersionsResponse {
  defaultVersion: string;
  versions: ApiVersionInfo[];
}

export const API_VERSIONS: ApiVersionInfo[] = [
  {
    version: "2026-04-01",
    status: "active",
    releaseDate: "2026-04-01",
    sunsetDate: null,
    changelogUrl: "https://docs.lancepay.xyz/changelog/2026-04-01",
  },
  {
    version: "2025-10-01",
    status: "deprecated",
    releaseDate: "2025-10-01",
    sunsetDate: "2026-10-01",
    changelogUrl: "https://docs.lancepay.xyz/changelog/2025-10-01",
  },
  {
    version: "2025-01-01",
    status: "sunset",
    releaseDate: "2025-01-01",
    sunsetDate: "2025-12-31",
    changelogUrl: "https://docs.lancepay.xyz/changelog/2025-01-01",
  },
];

export const DEFAULT_API_VERSION = "2026-04-01";

/** Header clients set to pin requests to a specific API version. */
export const API_VERSION_HEADER = "x-api-version";
/** Header the gateway forwards to route handlers once the version is resolved. */
export const RESOLVED_API_VERSION_HEADER = "x-api-version-resolved";

export interface ResolvedApiVersion {
  version: string;
  info: ApiVersionInfo;
}

export type ApiVersionResolution =
  | { ok: true; result: ResolvedApiVersion }
  | { ok: false; error: string };

function findVersion(version: string): ApiVersionInfo | undefined {
  return API_VERSIONS.find((v) => v.version === version);
}

/**
 * Resolves the API version pinned by a request's `x-api-version` header.
 * Omitted header -> defaults to `DEFAULT_API_VERSION`. Unknown version ->
 * rejected so a typo doesn't silently fall back to a different version.
 */
export function resolveApiVersion(headerValue: string | null | undefined): ApiVersionResolution {
  const requested = headerValue?.trim();

  if (!requested) {
    const info = findVersion(DEFAULT_API_VERSION);
    if (!info) {
      throw new Error(`DEFAULT_API_VERSION "${DEFAULT_API_VERSION}" is not in API_VERSIONS`);
    }
    return { ok: true, result: { version: DEFAULT_API_VERSION, info } };
  }

  const info = findVersion(requested);
  if (!info) {
    return { ok: false, error: `Unknown API version: ${requested}` };
  }
  return { ok: true, result: { version: requested, info } };
}

/** Deprecation/Sunset/Link headers to add for a deprecated or sunset version. */
export function deprecationHeadersFor(info: ApiVersionInfo): Record<string, string> {
  if (info.status === "active") return {};

  const headers: Record<string, string> = { Deprecation: "true" };
  if (info.sunsetDate) {
    headers.Sunset = new Date(info.sunsetDate).toUTCString();
  }
  headers.Link = `<${info.changelogUrl}>; rel="deprecation"`;
  return headers;
}
