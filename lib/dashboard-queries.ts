import { useQuery } from "@tanstack/react-query";
import { usePrivy } from "@privy-io/react-auth";
import { apiFetch } from "@/lib/api-fetch";
import {
  getKycTierLimits,
  type TierLimitsResponse,
} from "@/lib/kyc-tier-limits-client";

export interface Invoice {
  id: string;
  invoiceNumber: string;
  clientEmail: string;
  clientName: string | null;
  description: string;
  amount: number;
  currency: string;
  status: string;
  paymentLink: string;
  dueDate: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface BankAccount {
  id: string;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
  isVerified: boolean;
  isDefault: boolean;
  createdAt: string;
}

export interface Withdrawal {
  id: string;
  type: string;
  status: string;
  amount: number;
  currency: string;
  createdAt: string;
  bankAccount?: {
    id: string;
    bankName: string;
    accountNumber: string;
  } | null;
}

export interface Balance {
  usdc?: string | number;
  [key: string]: unknown;
}

export function useInvoicesQuery() {
  const { getAccessToken } = usePrivy();
  return useQuery({
    queryKey: ["dashboard", "invoices"],
    queryFn: async () => {
      const token = await getAccessToken();
      if (!token) throw new Error("Authentication required");
      const data = await apiFetch<{ invoices: Invoice[] }>("/api/invoices", {
        headers: { Authorization: `Bearer ${token}` },
      });
      return data.invoices;
    },
  });
}

export function useBankAccountsQuery() {
  const { getAccessToken } = usePrivy();
  return useQuery({
    queryKey: ["dashboard", "bankAccounts"],
    queryFn: async () => {
      const token = await getAccessToken();
      if (!token) throw new Error("Authentication required");
      return apiFetch<{
        bankAccounts: BankAccount[];
        banks: Record<string, string>;
      }>("/api/bank-accounts", {
        headers: { Authorization: `Bearer ${token}` },
      });
    },
  });
}

export function useWithdrawalsQuery() {
  const { getAccessToken } = usePrivy();
  return useQuery({
    queryKey: ["dashboard", "withdrawals"],
    queryFn: async () => {
      const token = await getAccessToken();
      if (!token) throw new Error("Authentication required");
      const data = await apiFetch<{ withdrawals: Withdrawal[] }>(
        "/api/withdrawals",
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      return data.withdrawals;
    },
  });
}

export function useBalanceQuery() {
  const { getAccessToken } = usePrivy();
  return useQuery({
    queryKey: ["dashboard", "balance"],
    queryFn: async () => {
      const token = await getAccessToken();
      if (!token) throw new Error("Authentication required");
      return apiFetch<Balance>("/api/user/balance", {
        headers: { Authorization: `Bearer ${token}` },
      });
    },
  });
}

export function useExchangeRateQuery() {
  return useQuery({
    queryKey: ["dashboard", "exchangeRate"],
    queryFn: () => apiFetch<{ rate: number }>("/api/exchange-rate"),
  });
}

export function useTierLimitsQuery() {
  const { getAccessToken } = usePrivy();
  return useQuery({
    queryKey: ["dashboard", "tierLimits"],
    queryFn: async (): Promise<TierLimitsResponse> => {
      const token = await getAccessToken();
      if (!token) throw new Error("Authentication required");
      return getKycTierLimits(token);
    },
  });
}
