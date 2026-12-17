import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { reserveWithdrawalInTransaction } from "@/lib/withdrawal-ledger";

vi.mock("@/lib/email", () => ({
  sendAdminAlertEmail: vi.fn().mockResolvedValue(undefined),
}));

describe("reserveWithdrawalInTransaction (unit)", () => {
  const createMockTx = (ledgerAvailable: string, updateCount = 1) => {
    const tx = {
      userWithdrawalBalance: {
        upsert: vi.fn().mockResolvedValue(undefined),
        findUnique: vi.fn().mockResolvedValue({
          userId: "user-1",
          availableUsdc: ledgerAvailable,
        }),
        update: vi.fn().mockResolvedValue(undefined),
        updateMany: vi.fn().mockResolvedValue({ count: updateCount }),
      },
      withdrawalLedgerAudit: {
        create: vi.fn().mockResolvedValue(undefined),
      },
    };
    return tx as unknown as Prisma.TransactionClient & typeof tx;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reserves valid amount when balance is sufficient", async () => {
    const tx = createMockTx("100.00", 1);

    const result = await reserveWithdrawalInTransaction(
      tx,
      "user-1",
      "25.50",
      "100.00",
    );

    expect(result.status).toBe("reserved");
    expect(result.reconciledDrift).toBeUndefined();
    expect(tx.userWithdrawalBalance.updateMany).toHaveBeenCalledTimes(1);
  });

  it("returns invalid_amount for non-positive or malformed amounts", async () => {
    const tx = createMockTx("100.00", 1);

    const zero = await reserveWithdrawalInTransaction(tx, "user-1", "0", "100");
    const negative = await reserveWithdrawalInTransaction(
      tx,
      "user-1",
      "-5",
      "100",
    );

    expect(zero.status).toBe("invalid_amount");
    expect(negative.status).toBe("invalid_amount");
    expect(tx.userWithdrawalBalance.upsert).not.toHaveBeenCalled();
  });

  it("returns insufficient_funds when conditional updateMany matches 0 rows", async () => {
    const tx = createMockTx("20.00", 0);

    const result = await reserveWithdrawalInTransaction(
      tx,
      "user-1",
      "50.00",
      "20.00",
    );

    expect(result.status).toBe("insufficient_funds");
  });
});
