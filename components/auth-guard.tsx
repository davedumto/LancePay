"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useInactivityTimeout } from "@/hooks/useInactivityTimeout";

/**
 * Dashboard-shaped skeleton shown while auth state is resolving or redirecting,
 * preventing any flash of protected content.
 */
export function AuthGuardSkeleton() {
  return (
    <div
      role="status"
      aria-label="Checking authentication"
      aria-busy="true"
      data-testid="auth-guard-skeleton"
      className="min-h-screen bg-brand-light flex animate-pulse"
    >
      <aside className="hidden lg:block w-64 border-r border-brand-border bg-white p-6 space-y-4">
        <div className="h-8 w-32 rounded-lg bg-gray-200" />
        <div className="space-y-2 pt-4">
          <div className="h-9 w-full rounded-lg bg-gray-200" />
          <div className="h-9 w-full rounded-lg bg-gray-100" />
          <div className="h-9 w-full rounded-lg bg-gray-100" />
          <div className="h-9 w-full rounded-lg bg-gray-100" />
        </div>
      </aside>
      <main className="flex-1 p-4 pt-16 lg:p-8 lg:pt-8 space-y-6">
        <div className="h-8 w-48 rounded-lg bg-gray-200" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="h-28 rounded-2xl bg-white border border-brand-border" />
          <div className="h-28 rounded-2xl bg-white border border-brand-border" />
          <div className="h-28 rounded-2xl bg-white border border-brand-border" />
        </div>
        <div className="h-64 rounded-2xl bg-white border border-brand-border" />
      </main>
    </div>
  );
}

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { ready, authenticated } = usePrivy();

  // Start inactivity timer only when authenticated
  useInactivityTimeout();

  useEffect(() => {
    if (ready && !authenticated) {
      router.replace("/login");
    }
  }, [ready, authenticated, router]);

  // Gate protected content until Privy has resolved and confirmed authentication.
  if (!ready || !authenticated) {
    return <AuthGuardSkeleton />;
  }

  return <>{children}</>;
}
