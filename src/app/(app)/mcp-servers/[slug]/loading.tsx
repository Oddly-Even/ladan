import { Skeleton } from "@/components/ui/skeleton";

export default function McpServerDetailLoading() {
  return (
    <div>
      <header className="mb-6 border-b border-border-subtle pb-5">
        <Skeleton className="mb-3 h-4 w-28" />
        <div className="flex items-start justify-between gap-6">
          <div className="min-w-0 grid gap-2">
            <Skeleton className="h-7 w-56" />
            <Skeleton className="h-4 w-96" />
          </div>
          <Skeleton className="h-8 w-8 rounded-md" />
        </div>
      </header>
      <section className="grid gap-3">
        <div className="flex items-center justify-between">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-8 w-40" />
        </div>
        <Skeleton className="h-20 w-full rounded-lg" />
        <Skeleton className="h-20 w-full rounded-lg" />
      </section>
    </div>
  );
}
