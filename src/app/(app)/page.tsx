import Link from "next/link";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NewCollectionDialog } from "./new-collection-dialog";

export const dynamic = "force-dynamic";

export default async function CollectionsPage() {
  const [collections, models] = await Promise.all([listCollections(), listEmbeddingModels()]);

  return (
    <div className="grid gap-6">
      <header className="flex items-baseline justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Collections</h1>
          <p className="text-muted-foreground text-sm">
            A Collection groups crawl sources under a pinned embedding model. To expose one over
            MCP, attach a <code>search_knowledge</code> tool to an MCP server.
          </p>
        </div>
        <NewCollectionDialog availableModels={models} />
      </header>

      {collections.length === 0 ? (
        <Card>
          <CardContent className="text-muted-foreground py-12 text-center text-sm">
            No collections yet. Create one to start ingesting content.
            {models.length === 0 ? (
              <p className="mt-2">
                You'll first need to register an embedding model under{" "}
                <Link href="/providers" className="underline">
                  Providers &amp; models
                </Link>
                .
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {collections.map((c) => (
            <Link key={c.id} href={`/collections/${c.slug}`}>
              <Card className="hover:bg-accent/40 transition">
                <CardHeader className="flex flex-row items-baseline justify-between">
                  <CardTitle className="text-base">{c.name}</CardTitle>
                  <code className="text-muted-foreground text-xs">{c.slug}</code>
                </CardHeader>
                <CardContent className="text-muted-foreground text-xs">
                  created {new Date(c.createdAt).toLocaleDateString()}
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
