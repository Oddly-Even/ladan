import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function ProvidersLoading() {
  return (
    <div className="grid gap-10">
      <header className="border-b border-border-subtle pb-5">
        <div className="flex items-start justify-between gap-6">
          <div className="min-w-0 grid gap-2">
            <Skeleton className="h-7 w-72" />
            <Skeleton className="h-4 w-96" />
          </div>
        </div>
      </header>
      {[0, 1].map((section) => (
        <section key={section} className="grid gap-3">
          <div className="flex items-baseline justify-between">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-8 w-32" />
          </div>
          <div className="grid gap-2">
            {[0, 1].map((i) => (
              <Card key={i} className="px-4 py-4">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-3 w-64" />
              </Card>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
