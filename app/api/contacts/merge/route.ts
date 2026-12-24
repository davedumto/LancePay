import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAuthToken } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { mergeNotes } from "@/lib/contact-merge";

async function getAuthenticatedUser(request: NextRequest) {
  const authToken = request.headers
    .get("authorization")
    ?.replace("Bearer ", "");
  if (!authToken) return null;
  const claims = await verifyAuthToken(authToken);
  if (!claims) return null;
  return prisma.user.findUnique({ where: { privyId: claims.userId } });
}

const contactSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  company: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * POST /api/contacts/merge
 *
 * Merges `loserId` into `winnerId`: repoints any Invoice whose
 * `clientEmail` matches the loser's email to the winner's email (Invoice
 * has no direct contactId FK — `clientEmail` is how it associates to a
 * contact today), concatenates distinct notes, and soft-deletes the loser.
 * Logged via `logger.info` as the audit entry — Contact has no `AuditEvent`
 * relation (that model is invoice-scoped only), see this PR's Caveats.
 */
export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (typeof body !== "object" || body === null) {
      return NextResponse.json(
        { error: "Request body must be a JSON object" },
        { status: 400 },
      );
    }
    const { winnerId, loserId } = body as Record<string, unknown>;
    if (
      typeof winnerId !== "string" ||
      !winnerId ||
      typeof loserId !== "string" ||
      !loserId
    ) {
      return NextResponse.json(
        { error: "winnerId and loserId are required" },
        { status: 400 },
      );
    }
    if (winnerId === loserId) {
      return NextResponse.json(
        { error: "winnerId and loserId must be different" },
        { status: 400 },
      );
    }

    const [winner, loser] = await Promise.all([
      prisma.contact.findFirst({
        where: { id: winnerId, userId: user.id, deletedAt: null },
      }),
      prisma.contact.findFirst({
        where: { id: loserId, userId: user.id, deletedAt: null },
      }),
    ]);
    if (!winner || !loser) {
      return NextResponse.json(
        { error: "Both contacts must exist and belong to the caller" },
        { status: 404 },
      );
    }

    const mergedNotes = mergeNotes(winner.notes, loser.notes);

    const result = await prisma.$transaction(async (tx) => {
      const repointedInvoices = await tx.invoice.updateMany({
        where: { userId: user.id, clientEmail: loser.email },
        data: { clientEmail: winner.email },
      });

      const mergedWinner = await tx.contact.update({
        where: { id: winner.id },
        data: { notes: mergedNotes },
        select: contactSelect,
      });

      await tx.contact.update({
        where: { id: loser.id },
        data: { deletedAt: new Date() },
      });

      return { mergedWinner, repointedInvoiceCount: repointedInvoices.count };
    });

    logger.info(
      {
        event: "contact.merged",
        userId: user.id,
        winnerId: winner.id,
        loserId: loser.id,
        repointedInvoiceCount: result.repointedInvoiceCount,
      },
      "Contacts merged",
    );

    return NextResponse.json({
      contact: result.mergedWinner,
      repointedInvoiceCount: result.repointedInvoiceCount,
    });
  } catch (error) {
    logger.error({ err: error }, "POST /api/contacts/merge error");
    return NextResponse.json(
      { error: "Failed to merge contacts" },
      { status: 500 },
    );
  }
}
