import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { PrismaClient, Prisma } from "@prisma/client";
import { reserveWithdrawalInTransaction } from "@/lib/withdrawal-ledger";

const hasDatabase = Boolean(process.env.DATABASE_URL);
const describePg = hasDatabase ? describe : describe.skip;

describePg("Postgres integration: withdrawals & MoonPay settlement", () => {
  let prisma: PrismaClient;
  let testUserId: string;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    await prisma.$connect();
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.transaction.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.invoice.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.withdrawalLedgerAudit.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.userWithdrawalBalance.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const user = await prisma.user.create({
      data: {
        privyId: `did:privy:int-${suffix}`,
        email: `int-${suffix}@example.test`,
      },
    });
    testUserId = user.id;
    createdUserIds.push(user.id);
  });

  it("reserves withdrawal balance atomically and rejects insufficient funds", async () => {
    const ok = await prisma.$transaction((tx) =>
      reserveWithdrawalInTransaction(tx, testUserId, "40.00", "100.00"),
    );
    expect(ok.status).toBe("reserved");

    const row = await prisma.userWithdrawalBalance.findUnique({
      where: { userId: testUserId },
    });
    expect(row?.availableUsdc.toString()).toBe("60");

    const insufficient = await prisma.$transaction((tx) =>
      reserveWithdrawalInTransaction(tx, testUserId, "75.00", "60.00"),
    );
    expect(insufficient.status).toBe("insufficient_funds");

    const unchanged = await prisma.userWithdrawalBalance.findUnique({
      where: { userId: testUserId },
    });
    expect(unchanged?.availableUsdc.toString()).toBe("60");
  });

  it("reconciles ledger drift and records a WithdrawalLedgerAudit row", async () => {
    await prisma.userWithdrawalBalance.create({
      data: { userId: testUserId, availableUsdc: "100.00" },
    });

    const res = await prisma.$transaction((tx) =>
      reserveWithdrawalInTransaction(tx, testUserId, "25.00", "60.00"),
    );
    expect(res.status).toBe("reserved");
    expect(res.reconciledDrift?.toString()).toBe("40");

    const audits = await prisma.withdrawalLedgerAudit.findMany({
      where: { userId: testUserId },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].drift.toString()).toBe("40");

    const updated = await prisma.userWithdrawalBalance.findUnique({
      where: { userId: testUserId },
    });
    expect(updated?.availableUsdc.toString()).toBe("35");
  });

  it("enforces unique idempotencyKey constraint on Transaction", async () => {
    const idempotencyKey = `idem-${Date.now()}`;

    await prisma.transaction.create({
      data: {
        userId: testUserId,
        type: "withdrawal",
        status: "pending",
        amount: "25.00",
        currency: "USD",
        idempotencyKey,
      },
    });

    await expect(
      prisma.transaction.create({
        data: {
          userId: testUserId,
          type: "withdrawal",
          status: "pending",
          amount: "25.00",
          currency: "USD",
          idempotencyKey,
        },
      }),
    ).rejects.toThrowError(Prisma.PrismaClientKnownRequestError);
  });

  it("settles MoonPay invoice conditionally once and prevents double settlement", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const invoice = await prisma.invoice.create({
      data: {
        userId: testUserId,
        invoiceNumber: `INV-${suffix}`,
        clientEmail: "client@example.test",
        description: "Milestone 1",
        amount: "150.00",
        currency: "USD",
        status: "pending",
        paymentLink: `https://pay.example.test/${suffix}`,
      },
    });

    const firstSettlement = await prisma.$transaction(async (tx) => {
      const updated = await tx.invoice.updateMany({
        where: { id: invoice.id, status: "pending" },
        data: { status: "paid", paidAt: new Date() },
      });
      if (updated.count === 0) return false;
      await tx.transaction.create({
        data: {
          userId: testUserId,
          invoiceId: invoice.id,
          type: "payment",
          status: "completed",
          amount: "150.00",
          currency: "USD",
          externalId: `mp-${suffix}`,
          completedAt: new Date(),
        },
      });
      return true;
    });
    expect(firstSettlement).toBe(true);

    const secondSettlement = await prisma.$transaction(async (tx) => {
      const updated = await tx.invoice.updateMany({
        where: { id: invoice.id, status: "pending" },
        data: { status: "paid", paidAt: new Date() },
      });
      return updated.count > 0;
    });
    expect(secondSettlement).toBe(false);
  });
});
