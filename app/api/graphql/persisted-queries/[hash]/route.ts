import { NextResponse, type NextRequest } from "next/server";
import { verifyApiKeyWithReason } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getPersistedQuery } from "@/lib/persisted-queries";
import { recordApiKeyUsage } from "@/lib/api-key-usage";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ hash: string }> | { hash: string } },
) {
  const authedApiKeyId: { current: string | null } = { current: null };
  const response = await handleGet(request, context, authedApiKeyId);

  if (authedApiKeyId.current) {
    recordApiKeyUsage(authedApiKeyId.current, response.status >= 400).catch(() => {
      // Usage recording must never fail the actual request.
    });
  }

  return response;
}

async function handleGet(
  request: NextRequest,
  context: { params: Promise<{ hash: string }> | { hash: string } },
  authedApiKeyId: { current: string | null },
): Promise<NextResponse> {
  try {
    const rawApiKey =
      request.headers.get("x-api-key") ||
      request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

    if (!rawApiKey) {
      return NextResponse.json(
        { error: "Unauthorized: API key required" },
        { status: 401 },
      );
    }

    const auth = await verifyApiKeyWithReason(rawApiKey);
    if (!auth.ok) {
      const error =
        auth.code === "API_KEY_EXPIRED"
          ? "Unauthorized: API key has expired"
          : "Unauthorized: Invalid API key";
      return NextResponse.json({ error, code: auth.code }, { status: 401 });
    }

    const { apiKey } = auth;
    authedApiKeyId.current = apiKey.id;

    // Reject lookup when developer app is disabled
    if (!apiKey.isActive) {
      return NextResponse.json(
        { error: "Developer app is disabled" },
        { status: 403 },
      );
    }

    // Check sandbox mode vs gateway mode mismatch
    const gatewayMode = request.headers.get("x-gateway-mode") || "live";
    const activeSandboxSession = await prisma.sandboxSession.findFirst({
      where: {
        apiKeyId: apiKey.id,
        status: "active",
      },
    });
    const isAppSandbox = Boolean(
      activeSandboxSession ||
      apiKey.name?.toLowerCase().includes("sandbox") ||
      request.headers.get("x-sandbox-mode") === "true",
    );

    if (gatewayMode === "live" && isAppSandbox) {
      return NextResponse.json(
        {
          error:
            "Mode mismatch: Sandbox developer app cannot query live gateway",
        },
        { status: 403 },
      );
    }

    if (gatewayMode === "sandbox" && !isAppSandbox) {
      return NextResponse.json(
        {
          error:
            "Mode mismatch: Live developer app cannot query sandbox gateway",
        },
        { status: 403 },
      );
    }

    const { hash } = await Promise.resolve(context.params);
    if (!hash) {
      return NextResponse.json(
        { error: "Query hash is required" },
        { status: 400 },
      );
    }

    // Resolve the hash scoped to caller's developer app — getPersistedQuery
    // increments accessCount and refreshes lastAccessedAt on each hit.
    const record = getPersistedQuery(apiKey.id, hash);

    // Indistinguishable 404 between not registered and not authorized
    if (!record || record.appId !== apiKey.id) {
      return NextResponse.json(
        { error: "Persisted query not found" },
        { status: 404 },
      );
    }

    return NextResponse.json(
      {
        hash: record.hash,
        query: record.query,
        accessCount: record.accessCount,
        lastAccessedAt: record.lastAccessedAt,
        appId: apiKey.id,
      },
      { status: 200 },
    );
  } catch (_error) {
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
