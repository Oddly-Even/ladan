import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Loading state for the Collections home. Heights match the production card
 * exactly so the layout doesn't shift on transition.
 */
export default function CollectionsLoading() {
  return (
    <div>
      <header className="mb-6 border-b border-border-subtle pb-5">
        <div className="flex items-start justify-between gap-6">
          <div className="min-w-0 grid gap-2">
            <Skeleton className="h-7 w-40" />
            <Skeleton className="h-4 w-80" />
          </div>
          <Skeleton className="h-8 w-32" />
        </div>
      </header>
      <div className="grid gap-3">
        {[0, 1, 2].map((i) => (
          <Card key={i} className="px-5 py-4">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-3 w-72" />
            <Skeleton className="h-3 w-64" />
          </Card>
        ))}
      </div>
    </div>
  );
}
