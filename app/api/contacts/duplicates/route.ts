import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { logger } from "@/lib/logger";
import {
  findDuplicateContactPairs,
  MAX_CONTACTS_FOR_DUPLICATE_SCAN,
} from "@/lib/contact-merge";

async function getAuthenticatedUser(request: NextRequest) {
  const authToken = request.headers
    .get("authorization")
    ?.replace("Bearer ", "");
  if (!authToken) return null;
  const claims = await verifyAuthToken(authToken);
  if (!claims) return null;
  return prisma.user.findUnique({ where: { privyId: claims.userId } });
}

/**
 * GET /api/contacts/duplicates
 *
 * Reports potential duplicate contacts by name similarity (exact-email
 * duplicates are already prevented at write time — see POST
 * /api/contacts). Scans at most `MAX_CONTACTS_FOR_DUPLICATE_SCAN` of the
 * caller's active contacts, newest first, since the comparison is O(n^2).
 */
export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const contacts = await prisma.contact.findMany({
      where: { userId: user.id, deletedAt: null },
      select: { id: true, name: true, email: true },
      orderBy: { createdAt: "desc" },
      take: MAX_CONTACTS_FOR_DUPLICATE_SCAN,
    });

    const duplicates = findDuplicateContactPairs(contacts);

    return NextResponse.json({ duplicates, scanned: contacts.length });
  } catch (error) {
    logger.error({ err: error }, "GET /api/contacts/duplicates error");
    return NextResponse.json(
      { error: "Failed to detect duplicate contacts" },
      { status: 500 },
    );
  }
}
