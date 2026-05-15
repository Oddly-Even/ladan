import Link from "next/link";
import { Library } from "lucide-react";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { NewCollectionDialog } from "./new-collection-dialog";
import { CollectionCard } from "./_components/collection-card";

export const dynamic = "force-dynamic";

export default async function CollectionsPage() {
  const [collections, models] = await Promise.all([
    listCollectionsWithStats(),
    listEmbeddingModels(),
  ]);

  return (
    <div>
      <PageHeader
        title="Collections"
        subtitle="Crawled web sources grouped into searchable, MCP-addressable spaces."
        action={<NewCollectionDialog availableModels={models} />}
      />

      {collections.length === 0 ? (
        <EmptyState
          icon={<Library className="size-5" strokeWidth={1.5} />}
          title="No collections yet"
          description="Collections group crawled sources under a single embedding model. Create one to start ingesting."
          primaryAction={<NewCollectionDialog availableModels={models} />}
          secondaryAction={
            models.length === 0 ? (
              <Link
                href="/providers"
                className="text-muted-foreground text-[13px] underline-offset-4 hover:underline"
              >
                Set up an embedding model →
              </Link>
            ) : null
          }
        />
      ) : (
        <div className="grid gap-3">
          {collections.map((c) => (
            <CollectionCard key={c.id} collection={c} />
          ))}
        </div>
      )}
    </div>
  );
}
