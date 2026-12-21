import { NextResponse, type NextRequest } from "next/server";
import {
  API_VERSIONS,
  DEFAULT_API_VERSION,
  type ApiVersionInfo,
  type ApiVersionsResponse,
} from "@/lib/api-versions";

export type { ApiVersionInfo, ApiVersionsResponse };
export { API_VERSIONS, DEFAULT_API_VERSION };

export async function GET(_request: NextRequest) {
  try {
    const responseData: ApiVersionsResponse = {
      defaultVersion: DEFAULT_API_VERSION,
      versions: API_VERSIONS,
    };

    return NextResponse.json(responseData, {
      status: 200,
      headers: {
        "Cache-Control":
          "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
        Vary: "Accept-Encoding",
      },
    });
  } catch (_error) {
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
