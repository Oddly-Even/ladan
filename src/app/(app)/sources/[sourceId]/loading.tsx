import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function SourceDetailLoading() {
  return (
    <div>
      <header className="mb-6 border-b border-border-subtle pb-5">
        <Skeleton className="mb-3 h-4 w-32" />
        <Skeleton className="h-7 w-96" />
        <Skeleton className="mt-2 h-4 w-72" />
      </header>
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Card key={i} className="grid gap-2 px-4 py-3">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-7 w-24" />
            <Skeleton className="h-3 w-28" />
          </Card>
        ))}
      </div>
      <Skeleton className="mb-3 h-5 w-32" />
      <Skeleton className="h-16 w-full rounded-lg" />
    </div>
  );
}
