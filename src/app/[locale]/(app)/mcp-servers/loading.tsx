import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function McpServersLoading() {
  return (
    <div>
      <header className="border-border-subtle mb-6 border-b pb-5">
        <div className="flex items-start justify-between gap-6">
          <div className="grid min-w-0 gap-2">
            <Skeleton className="h-7 w-44" />
            <Skeleton className="h-4 w-96" />
          </div>
          <Skeleton className="h-8 w-36" />
        </div>
      </header>
      <div className="grid gap-4">
        {[0, 1].map((i) => (
          <Card key={i} className="px-4 py-4">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-3 w-60" />
            <Skeleton className="h-3 w-72" />
          </Card>
        ))}
      </div>
    </div>
  );
}
