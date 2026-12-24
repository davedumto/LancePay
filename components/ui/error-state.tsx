"use client";

import { AlertCircle, RefreshCcw } from "lucide-react";
import { cn } from "@/lib/utils";

interface ErrorStateProps {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export function ErrorState({
  title = "Something went wrong",
  message = "We couldn't load this data. Please try again.",
  onRetry,
  retryLabel = "Try again",
  className,
}: ErrorStateProps) {
  return (
    <div role="alert" className={cn("bg-white rounded-xl border border-red-200 p-8 text-center", className)}>
      <div
        aria-hidden="true"
        className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600"
      >
        <AlertCircle className="h-6 w-6" />
      </div>
      <p className="text-base font-semibold text-brand-black">{title}</p>
      <p className="mt-1 text-sm text-brand-gray">{message}</p>
      {onRetry && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 rounded-lg bg-brand-black px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 transition-colors"
          >
            <RefreshCcw className="h-4 w-4" aria-hidden="true" />
            {retryLabel}
          </button>
        </div>
      )}
    </div>
  );
}
