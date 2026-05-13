import { notFound } from "next/navigation";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import { listCrawlSourcesForCollection } from "@/lib/sources/crawl-sources";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { NewSourceDialog } from "./new-source-dialog";
import { SourceCard } from "./source-card";
import { CollectionActions } from "./collection-actions";

export const dynamic = "force-dynamic";

export default async function CollectionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // One query: collection + the embedding model pinned for it. Lets the
  // header surface model+dim so the operator can see at a glance which
  // vector space this Collection's chunks live in.
  const [row] = await db
    .select({
      collection,
      model: embeddingModel,
    })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(eq(collection.slug, slug))
    .limit(1);
  if (!row) notFound();
  const { collection: c, model } = row;

  const sources = await listCrawlSourcesForCollection(slug);

  return (
    <div className="grid gap-6">
      <header className="grid gap-1">
        <div className="flex items-start justify-between gap-4">
          <div className="grid gap-1">
            <h1 className="text-2xl font-semibold">{c.name}</h1>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <code className="text-muted-foreground font-mono">{c.slug}</code>
              <Badge
                variant="outline"
                title={`Pinned embedding model — chunks live in chunk_embedding_${model.dim}`}
              >
                {model.name}
              </Badge>
              <Badge variant="secondary" className="font-mono">
                {model.modelName} · dim {model.dim}
              </Badge>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <CollectionActions slug={c.slug} name={c.name} />
            <Link
              href="/"
              className="text-muted-foreground hover:text-foreground text-sm underline"
            >
              ← Collections
            </Link>
          </div>
        </div>
        <Card className="bg-muted/30">
          <CardContent className="text-muted-foreground text-xs">
            Expose this Collection over MCP by creating an MCP server under{" "}
            <Link href="/mcp-servers" className="underline">
              MCP servers
            </Link>{" "}
            and attaching a <code>search_knowledge</code> tool pointing at this Collection.
          </CardContent>
        </Card>
      </header>

      <Separator />

      <section className="grid gap-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-medium">Crawl sources ({sources.length})</h2>
          <NewSourceDialog collectionSlug={c.slug} />
        </div>
        {sources.length === 0 ? (
          <Card>
            <CardContent className="text-muted-foreground py-10 text-center text-sm">
              No sources yet. Add a URL above to start crawling.
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3">
            {sources.map((s) => (
              <SourceCard key={s.id} source={s} collectionSlug={c.slug} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
