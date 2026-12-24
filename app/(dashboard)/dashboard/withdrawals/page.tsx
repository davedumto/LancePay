"use client";

import { useState, useEffect, useCallback } from "react";
import { ArrowUpRight, Plus, Building2 } from "lucide-react";
import { usePrivy } from "@privy-io/react-auth";
import { apiFetch } from "@/lib/api-fetch";
import {
  getKycTierLimits,
  type TierLimitsResponse,
} from "@/lib/kyc-tier-limits-client";
import { PageSkeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";

export default function WithdrawalsPage() {
  const [rate, setRate] = useState(1600);
  const [bankAccounts, setBankAccounts] = useState<any[]>([]);
  const [banks, setBanks] = useState<Record<string, string>>({});
  const [withdrawals, setWithdrawals] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showAddBank, setShowAddBank] = useState(false);
  const [newBank, setNewBank] = useState({ bankCode: "", accountNumber: "" });
  const [amount, setAmount] = useState("");
  const [selectedBank, setSelectedBank] = useState("");
  const [balance, setBalance] = useState<any>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAddingBank, setIsAddingBank] = useState(false);
  const [tierLimits, setTierLimits] = useState<TierLimitsResponse | null>(null);

  const { getAccessToken } = usePrivy();

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const token = await getAccessToken();
      if (!token) {
        setIsLoading(false);
        return;
      }

      const auth = { headers: { Authorization: `Bearer ${token}` } };
      const [rateData, banksData, withdrawData, balanceData, tierLimitsData] =
        await Promise.all([
          apiFetch<any>("/api/exchange-rate").catch(() => null),
          apiFetch<any>("/api/bank-accounts", auth).catch(() => null),
          apiFetch<any>("/api/withdrawals", auth).catch(() => null),
          apiFetch<any>("/api/user/balance", auth).catch(() => null),
          getKycTierLimits(token).catch(() => null),
        ]);

      if (!banksData && !withdrawData) {
        setLoadError("Failed to load withdrawal data. Please try again.");
        return;
      }

      if (rateData) setRate(rateData.rate);
      if (banksData) {
        setBankAccounts(banksData.bankAccounts);
        setBanks(banksData.banks || {});
        if (banksData.bankAccounts[0])
          setSelectedBank(banksData.bankAccounts[0].id);
      }
      if (withdrawData) setWithdrawals(withdrawData.withdrawals);
      if (balanceData) setBalance(balanceData);
      if (tierLimitsData) setTierLimits(tierLimitsData);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "Failed to load withdrawal data. Please try again.",
      );
    } finally {
      setIsLoading(false);
    }
  }, [getAccessToken]);

  useEffect(() => {
    load();
  }, [load]);

  const addBankAccount = async () => {
    if (isAddingBank) return;
    const token = await getAccessToken();
    if (!token) return;
    setIsAddingBank(true);
    try {
      const res = await fetch("/api/bank-accounts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(newBank),
      });
      if (res.ok) {
        const bank = await res.json();
        setBankAccounts([bank, ...bankAccounts]);
        setShowAddBank(false);
        setNewBank({ bankCode: "", accountNumber: "" });
        setSelectedBank(bank.id);
      }
    } finally {
      setIsAddingBank(false);
    }
  };

  const withdraw = async () => {
    if (!amount || !selectedBank || isSubmitting) return;
    const token = await getAccessToken();
    if (!token) return;
    setIsSubmitting(true);
    // Idempotency key ensures a rapid double-click / retry with the same
    // key is a no-op on the backend instead of two real bank payouts.
    const idempotencyKey =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const res = await fetch("/api/withdrawals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          amount: parseFloat(amount),
          bankAccountId: selectedBank,
          idempotencyKey,
        }),
      });
      if (res.ok) {
        const w = await res.json();
        setWithdrawals([w, ...withdrawals]);
        setAmount("");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="max-w-2xl mx-auto space-y-6">
        <h1 className="text-3xl font-bold text-brand-black">Withdrawals</h1>
        <PageSkeleton count={3} label="Loading withdrawals" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-2xl mx-auto space-y-6">
        <h1 className="text-3xl font-bold text-brand-black">Withdrawals</h1>
        <ErrorState
          title="Unable to load withdrawals"
          message={loadError}
          onRetry={load}
        />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <h1 className="text-3xl font-bold text-brand-black">Withdrawals</h1>

      {/* Exchange Rate Card */}
      <div className="bg-white rounded-xl border border-brand-border p-6">
        <p className="text-sm text-brand-gray mb-1">Current Rate</p>
        <p className="text-2xl font-bold text-brand-black">
          ₦{rate.toLocaleString()} / $1
        </p>
        {balance?.usdc && (
          <p className="text-sm text-brand-gray mt-1">
            Available: {balance.usdc} USDC
          </p>
        )}
      </div>

      {/* Withdraw Card */}
      <div className="bg-white rounded-xl border border-brand-border p-6 space-y-4">
        <h2 className="text-lg font-semibold">Withdraw to Nigerian Bank</h2>

        {bankAccounts.length === 0 ? (
          <EmptyState
            icon={<Building2 className="h-6 w-6" />}
            title="No bank accounts linked"
            description="Add a bank account to withdraw funds to your local account."
            className="border-dashed"
          />
        ) : (
          <>
            <div>
              <label
                htmlFor="withdrawal-bank-select"
                className="block text-sm font-medium mb-2"
              >
                Bank Account
              </label>
              <select
                id="withdrawal-bank-select"
                value={selectedBank}
                onChange={(e) => setSelectedBank(e.target.value)}
                className="w-full px-4 py-3 border border-brand-border rounded-lg"
              >
                {bankAccounts.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.bankName} - ****{b.accountNumber.slice(-4)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="withdrawal-amount-input"
                className="block text-sm font-medium mb-2"
              >
                Amount (USD)
              </label>
              <input
                id="withdrawal-amount-input"
                type="number"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="w-full px-4 py-3 border border-brand-border rounded-lg"
              />
              {amount && (
                <p className="text-sm text-brand-gray mt-1">
                  ≈ ₦{(parseFloat(amount || "0") * rate).toLocaleString()}
                </p>
              )}
              {tierLimits && (
                <p className="text-xs text-brand-gray mt-1">
                  {tierLimits.currentTier === "unverified"
                    ? "Complete KYC verification to withdraw."
                    : `Your ${tierLimits.currentTier} tier limit: $${tierLimits.currentLimits.maxPerTransactionUsdc.toLocaleString()} per withdrawal, $${tierLimits.currentLimits.maxPerDayUsdc.toLocaleString()} per day.`}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={withdraw}
              disabled={!amount || isSubmitting}
              className="w-full py-3 bg-brand-black text-white rounded-lg font-medium hover:bg-gray-800 disabled:opacity-50 flex items-center justify-center gap-2"
            >
              <ArrowUpRight className="w-5 h-5" aria-hidden="true" />{" "}
              {isSubmitting ? "Processing..." : "Withdraw"}
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => setShowAddBank(!showAddBank)}
          className="w-full py-3 border border-brand-border rounded-lg font-medium hover:bg-brand-light flex items-center justify-center gap-2"
        >
          <Plus className="w-5 h-5" aria-hidden="true" /> Add Bank Account
        </button>

        {showAddBank && (
          <div className="space-y-3 p-4 bg-brand-light rounded-lg">
            <select
              aria-label="Select Bank"
              value={newBank.bankCode}
              onChange={(e) =>
                setNewBank({ ...newBank, bankCode: e.target.value })
              }
              className="w-full px-4 py-3 border border-brand-border rounded-lg bg-white"
            >
              <option value="">Select Bank</option>
              {Object.entries(banks).map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
            <input
              type="text"
              aria-label="Account Number"
              placeholder="Account Number (10 digits)"
              maxLength={10}
              value={newBank.accountNumber}
              onChange={(e) =>
                setNewBank({ ...newBank, accountNumber: e.target.value })
              }
              className="w-full px-4 py-3 border border-brand-border rounded-lg"
            />
            <button
              type="button"
              onClick={addBankAccount}
              disabled={
                !newBank.bankCode ||
                newBank.accountNumber.length !== 10 ||
                isAddingBank
              }
              className="w-full py-3 bg-brand-black text-white rounded-lg disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isAddingBank ? "Adding Bank..." : "Add Bank"}
            </button>
          </div>
        )}
      </div>

      {/* Withdrawal History */}
      <div className="bg-white rounded-xl border border-brand-border p-6">
        <h2 className="text-lg font-semibold mb-4">Withdrawal History</h2>
        {withdrawals.length === 0 ? (
          <EmptyState
            icon={<ArrowUpRight className="h-6 w-6" />}
            title="No withdrawals yet"
            description="Your bank withdrawal history will appear here once you cash out."
            className="border-dashed"
          />
        ) : (
          <ul className="space-y-3">
            {withdrawals.map((w) => (
              <li
                key={w.id}
                className="flex items-center justify-between p-3 bg-brand-light rounded-lg"
              >
                <div className="flex items-center gap-3">
                  <Building2
                    className="w-5 h-5 text-brand-gray"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="font-medium">{w.bankAccount?.bankName}</p>
                    <p className="text-sm text-brand-gray">
                      {new Date(w.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-bold">${Number(w.amount).toFixed(2)}</p>
                  <p className="text-xs capitalize text-brand-gray">
                    {w.status}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
