"use client";

import { cn } from "@/lib/utils";

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-lg bg-gray-200", className)}
    />
  );
}

interface PageSkeletonProps {
  count?: number;
  layout?: "stack" | "grid";
  label?: string;
  className?: string;
}

export function PageSkeleton({
  count = 3,
  layout = "stack",
  label = "Loading content",
  className,
}: PageSkeletonProps) {
  const containerClass =
    layout === "grid" ? "grid grid-cols-1 md:grid-cols-2 gap-4" : "space-y-4";

  return (
    <div role="status" aria-busy="true" aria-label={label} className={cn(containerClass, className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="bg-white rounded-xl border border-brand-border p-4 space-y-3">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      ))}
    </div>
  );
}
