import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Library } from "lucide-react";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listProviderCredentials } from "@/lib/providers/credentials";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { collectionHealthSummaries } from "@/lib/health/aggregates";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Link } from "@/i18n/navigation";
import { NewCollectionDialog } from "./new-collection-dialog";
import { CollectionCard } from "./_components/collection-card";
import { ExternallyManagedSection } from "./_components/externally-managed-section";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Collections");
  return { title: t("metaTitle") };
}

export default async function CollectionsPage() {
  const [collections, models, credentials, t] = await Promise.all([
    listCollectionsWithStats(),
    listEmbeddingModels(),
    listProviderCredentials(),
    getTranslations("Collections"),
  ]);

  const credentialLabels = new Map(credentials.map((c) => [c.id, c.label]));
  const operatorOwned = collections.filter((c) => !c.externallyManaged);
  const externallyManaged = collections.filter((c) => c.externallyManaged);
  const defaultEmbeddingModelId = models.find((m) => m.isDefault)?.id;
  const modelsWithProvider = models.map((m) => ({
    id: m.id,
    name: m.name,
    providerLabel: credentialLabels.get(m.providerCredentialId) ?? "Unknown",
  }));
  const healthByCollection = await collectionHealthSummaries(collections.map((c) => c.id));

  return (
    <div>
      <PageHeader
        title={t("header.title")}
        subtitle={t("header.subtitle")}
        action={
          <NewCollectionDialog
            availableModels={modelsWithProvider}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
          />
        }
      />

      {collections.length === 0 ? (
        <EmptyState
          icon={<Library className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.description")}
          primaryAction={
            <NewCollectionDialog
              availableModels={modelsWithProvider}
              defaultEmbeddingModelId={defaultEmbeddingModelId}
            />
          }
          secondaryAction={
            models.length === 0 ? (
              <Link
                href="/providers"
                className="text-muted-foreground text-[13px] underline-offset-4 hover:underline"
              >
                {t("empty.setUpEmbeddingModel")} →
              </Link>
            ) : null
          }
        />
      ) : (
        <>
          {operatorOwned.length > 0 ? (
            <div className="grid gap-3">
              {operatorOwned.map((c) => (
                <CollectionCard
                  key={c.id}
                  collection={c}
                  needAttention={healthByCollection.get(c.id)?.needAttention ?? 0}
                />
              ))}
            </div>
          ) : null}

          <ExternallyManagedSection
            count={externallyManaged.length}
            header={t("externallyManaged.header", { count: externallyManaged.length })}
            ariaLabel={t("externallyManaged.ariaLabel", { count: externallyManaged.length })}
          >
            {externallyManaged.map((c) => (
              <CollectionCard key={c.id} collection={c} />
            ))}
          </ExternallyManagedSection>
        </>
      )}
    </div>
  );
}
